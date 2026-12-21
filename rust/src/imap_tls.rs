use rustls::{ClientConfig, ClientConnection, RootCertStore, StreamOwned, pki_types::ServerName};
use std::{
    io,
    net::{SocketAddr, TcpStream},
    sync::Arc,
    time::Duration,
};

/// Return a stream only after certificate and peer-name verification complete.
/// The rehearsal transport cannot connect outside loopback.
pub fn open_verified_loopback(
    address: SocketAddr,
    peer: ServerName<'static>,
    roots: RootCertStore,
) -> io::Result<StreamOwned<ClientConnection, TcpStream>> {
    const TIMEOUT: Duration = Duration::from_secs(5);
    if !address.ip().is_loopback() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "loopback address required",
        ));
    }
    let mut stream = TcpStream::connect_timeout(&address, TIMEOUT)?;
    stream.set_read_timeout(Some(TIMEOUT))?;
    stream.set_write_timeout(Some(TIMEOUT))?;
    let config =
        ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .with_safe_default_protocol_versions()
            .map_err(io::Error::other)?
            .with_root_certificates(roots)
            .with_no_client_auth();
    let mut connection = ClientConnection::new(Arc::new(config), peer).map_err(io::Error::other)?;
    while connection.is_handshaking() {
        connection.complete_io(&mut stream)?;
    }
    Ok(StreamOwned::new(connection, stream))
}
