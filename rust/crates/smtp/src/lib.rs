//! Building and sending messages. The result of a send says what is known about delivery, so
//! the outbox never repeats a message the server may already have accepted.

mod compose;
mod stream;

pub use compose::{ComposeError, Outgoing, check_recipients, compose, compose_draft};

use lettre::transport::smtp::{
    Error as SmtpError,
    authentication::{Credentials as SmtpCredentials, Mechanism},
    client::AsyncSmtpConnection,
    commands::{Data, Mail, Rcpt},
    extension::{ClientId, Extension, MailParameter},
};
use nuvora_core::{Credentials, ServerConfig};
use nuvora_net::{StartTls, Tls};
use std::{net::Ipv4Addr, time::Duration};
use stream::SmtpStream;
use tokio::time::timeout;

const COMMAND_TIMEOUT: Duration = Duration::from_secs(60);
const CONTENT_TIMEOUT: Duration = Duration::from_secs(600);

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Delivery {
    /// The server took responsibility for the message.
    Accepted,
    /// Certainly not sent. Trying again later can help.
    Retry(String),
    /// Certainly not sent, and the same message will be refused again.
    Rejected(String),
    /// Certainly not sent: the server refused the sign-in.
    AuthFailed,
    /// The connection broke after the whole message went out and before the server answered.
    /// It may have been delivered, so only a person can decide to send it again.
    Unknown,
}

/// Sign in and hang up, to check the settings.
pub async fn check(tls: &Tls, server: &ServerConfig, credentials: &Credentials) -> Delivery {
    match connect(tls, server, credentials).await {
        Ok(mut connection) => {
            quit(&mut connection).await;
            Delivery::Accepted
        }
        Err(failure) => failure,
    }
}

pub async fn send(
    tls: &Tls,
    server: &ServerConfig,
    credentials: &Credentials,
    message: &Outgoing,
) -> Delivery {
    match deliver(tls, server, credentials, message).await {
        Ok(()) => Delivery::Accepted,
        Err(result) => result,
    }
}

async fn deliver(
    tls: &Tls,
    server: &ServerConfig,
    credentials: &Credentials,
    message: &Outgoing,
) -> Result<(), Delivery> {
    let mut connection = connect(tls, server, credentials).await?;
    let envelope = &message.envelope;
    let mut options = Vec::new();
    let international = envelope
        .to()
        .iter()
        .chain(envelope.from())
        .any(|address| !address.to_string().is_ascii());
    if international {
        if !connection
            .server_info()
            .supports_feature(Extension::SmtpUtfEight)
        {
            return Err(Delivery::Rejected(
                "The server does not support international addresses.".into(),
            ));
        }
        options.push(MailParameter::SmtpUtfEight);
    }
    let mail = Mail::new(envelope.from().cloned(), options);
    unsent(connection.command(mail)).await?;
    // One refused recipient stops the message: nobody should learn later that a colleague
    // never got it.
    for recipient in envelope.to() {
        unsent(connection.command(Rcpt::new(recipient.clone(), Vec::new()))).await?;
    }
    let ready = unsent(connection.command(Data)).await?;
    if !ready.has_code(354) {
        return Err(Delivery::Retry("The server answered out of order.".into()));
    }

    // From here on the message can be accepted without this client hearing about it.
    match timeout(CONTENT_TIMEOUT, connection.message(&message.raw)).await {
        Ok(Ok(response)) if response.code().severity as u8 == 2 => {}
        Ok(Err(error)) if error.is_transient() || error.is_permanent() => {
            return Err(refusal(&error));
        }
        _ => return Err(Delivery::Unknown),
    }
    quit(&mut connection).await;
    Ok(())
}

async fn connect(
    tls: &Tls,
    server: &ServerConfig,
    credentials: &Credentials,
) -> Result<AsyncSmtpConnection, Delivery> {
    let connected = if server.implicit_tls {
        tls.connect(&server.host, server.port)
            .await
            .map(SmtpStream::fresh)
    } else {
        tls.connect_starttls(&server.host, server.port, StartTls::Smtp)
            .await
            .map(SmtpStream::after_starttls)
    };
    let stream = connected.map_err(|error| {
        Delivery::Retry(format!("Could not reach the server: {}", error.kind()))
    })?;
    // The greeting must not carry this computer's name.
    let hello = ClientId::Ipv4(Ipv4Addr::LOCALHOST);
    let mut connection = unsent(AsyncSmtpConnection::connect_with_transport(
        Box::new(stream),
        &hello,
    ))
    .await?;
    let (mechanisms, secret): (&[Mechanism], _) = match credentials {
        Credentials::Password { password, .. } => (&[Mechanism::Plain, Mechanism::Login], password),
        Credentials::XOAuth2 { access_token, .. } => (&[Mechanism::Xoauth2], access_token),
    };
    let sign_in = SmtpCredentials::new(credentials.user().to_owned(), secret.clone());
    match timeout(COMMAND_TIMEOUT, connection.auth(mechanisms, &sign_in)).await {
        Ok(Ok(_)) => Ok(connection),
        // Only a permanent reply means a wrong secret; servers use 4xx for "try later".
        Ok(Err(error)) if error.is_permanent() || error.is_client() => Err(Delivery::AuthFailed),
        Ok(Err(_)) | Err(_) => Err(Delivery::Retry("The sign-in did not finish.".into())),
    }
}

/// Run a step that comes before the message content: any failure means "not sent".
async fn unsent<T>(step: impl Future<Output = Result<T, SmtpError>>) -> Result<T, Delivery> {
    match timeout(COMMAND_TIMEOUT, step).await {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(error)) => Err(refusal(&error)),
        Err(_) => Err(Delivery::Retry("The server did not answer in time.".into())),
    }
}

fn refusal(error: &SmtpError) -> Delivery {
    if error.is_permanent() || error.is_client() {
        Delivery::Rejected(reason(error))
    } else if error.is_transient() {
        Delivery::Retry(reason(error))
    } else {
        Delivery::Retry("The connection to the server was lost.".into())
    }
}

/// The server's own words, bounded: they tell the person which address or limit is wrong.
fn reason(error: &SmtpError) -> String {
    error
        .to_string()
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(300)
        .collect()
}

async fn quit(connection: &mut AsyncSmtpConnection) {
    let _ = timeout(Duration::from_secs(5), connection.quit()).await;
}
