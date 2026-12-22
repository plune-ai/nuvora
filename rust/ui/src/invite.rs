//! The invitation in an open message. Nothing goes into the calendar before a person presses a
//! button, and an answer goes only where the card says.

use crate::{
    app::Mail,
    format, host,
    icons::{Glyph, Icon},
};
use leptos::{prelude::*, task::spawn_local};
use nuvora_core::view::{AttachmentMeta, Invitation, InvitationKind, Rsvp};

/// The answer, its button before and after, and what the card says then.
const ANSWERS: [(Rsvp, &str, &str, Icon, &str); 3] = [
    (
        Rsvp::Accepted,
        "Accept",
        "Going",
        Icon::Check,
        "On the calendar — you replied “Going”.",
    ),
    (
        Rsvp::Tentative,
        "Maybe",
        "Maybe",
        Icon::Info,
        "On the calendar as tentative — you replied “Maybe”.",
    ),
    (
        Rsvp::Declined,
        "Decline",
        "Declined",
        Icon::Close,
        "On the calendar as declined — you are not going.",
    ),
];

/// The file of a message that may be an invitation. Many programs send the same one twice, as a
/// part of the text and as a file.
pub fn calendar_file(files: &[AttachmentMeta]) -> Option<i64> {
    let is_calendar = |file: &&AttachmentMeta| {
        let kind = file.mime_type.as_deref().unwrap_or_default();
        let name = file.filename.as_deref().unwrap_or_default().to_lowercase();
        ["text/calendar", "application/ics"].contains(&kind)
            || name.ends_with(".ics")
            || name.ends_with(".ical")
    };
    files.iter().find(is_calendar).map(|file| file.id)
}

#[component]
pub fn InviteCard(mail: Mail, file: i64) -> impl IntoView {
    let found = RwSignal::new(None::<Invitation>);
    let busy = RwSignal::new(false);
    let error = RwSignal::new(None::<String>);
    // An answer has just gone out, as opposed to one from another day.
    let answered = RwSignal::new(false);
    // A file that cannot be read stays an ordinary file in the list below.
    let look = move || async move { found.set(host::invitation(file).await.ok().flatten()) };
    spawn_local(look());
    let take = move |answer: Option<Rsvp>| {
        busy.set(true);
        error.set(None);
        spawn_local(async move {
            match host::take_invitation(file, answer).await {
                Ok(()) => {
                    answered.set(answer.is_some());
                    mail.events.notify();
                    look().await;
                }
                Err(why) => error.set(Some(why)),
            }
            busy.set(false);
        });
    };
    move || {
        let invitation = found.get()?;
        let event = invitation.event.clone();
        let stored = event.id.is_some();
        let kind = invitation.kind;
        let place = invitation.organizer_address.clone();
        let organizer = event.organizer.as_ref();
        let organizer = organizer.map(|who| format!("Organised by {who}"));
        let about = [
            (
                Icon::Clock,
                Some(format::event_when(&event, mail.now.get_untracked())),
            ),
            (Icon::Repeat, event.repeats.clone()),
            (Icon::Pin, event.location.clone()),
            (Icon::User, organizer),
            (Icon::Info, hint(&invitation).map(str::to_owned)),
        ];
        let about = about.into_iter().filter_map(|(icon, text)| {
            let text = text?;
            Some(view! {
                <span class="invite-card__row">
                    <Glyph icon=icon size=13 />
                    {text}
                </span>
            })
        });
        let actions = match kind {
            InvitationKind::Answer => {
                let status = ANSWERS.iter().find(|known| Some(known.0) == event.answer);
                let status = match (status, stored && !invitation.one_date) {
                    (Some(known), _) => known.4,
                    (None, true) => "On the calendar.",
                    (None, false) => "You have not replied yet.",
                };
                let note = place.map(|place| match (answered.get_untracked(), event.answer) {
                    (true, _) => {
                        format!("Your reply is on its way to {place}. You can change your answer.")
                    }
                    (false, Some(_)) => {
                        "Changing your answer updates the same event — it will not be added twice."
                            .into()
                    }
                    (false, None) => format!("A reply will be sent to {place}."),
                });
                let chosen = event.answer;
                let buttons = ANSWERS.map(|(answer, label, done, icon, _)| {
                    let active = chosen == Some(answer);
                    // Once there is an answer, its check mark is the only sign in the row.
                    let icon = match (active, chosen) {
                        (true, _) => Some(Icon::Check),
                        (false, None) => Some(icon),
                        _ => None,
                    };
                    view! {
                        <button
                            type="button"
                            class="invite-card__btn"
                            class=("invite-card__btn--active", active)
                            aria-pressed=active.to_string()
                            disabled=busy
                            on:click=move |_| take(Some(answer))
                        >
                            {icon.map(|icon| view! { <Glyph icon=icon size=15 /> })}
                            {if active { done } else { label }}
                        </button>
                    }
                });
                view! {
                    <span class="invite-card__status" role="status">{status}</span>
                    <div class="invite-card__answers" role="group" aria-label="Your answer">
                        {buttons.collect_view()}
                    </div>
                    {note.map(|note| view! { <span class="invite-card__note">{note}</span> })}
                }
                .into_any()
            }
            InvitationKind::Cancelled if !invitation.news => ().into_any(),
            _ => {
                let (label, icon, open) = match (stored, invitation.news) {
                    (false, _) => ("Add to calendar", Icon::Plus, true),
                    (true, true) => ("Update the calendar", Icon::Refresh, true),
                    (true, false) => ("Added", Icon::Check, false),
                };
                view! {
                    <button
                        type="button"
                        class="invite-card__btn invite-card__btn--wide"
                        class=("invite-card__btn--primary", open)
                        class=("invite-card__btn--done", !open)
                        disabled=move || busy.get() || !open
                        on:click=move |_| take(None)
                    >
                        <Glyph icon=icon size=15 />
                        {label}
                    </button>
                    {open.then(|| view! {
                        <span class="invite-card__note">
                            "Nothing changes until you press the button."
                        </span>
                    })}
                }
                .into_any()
            }
        };
        let on_calendar = stored && !invitation.news && kind != InvitationKind::Cancelled;
        let eyebrow = match (kind, on_calendar) {
            (InvitationKind::Cancelled, _) => "Cancelled",
            (_, true) => "On the calendar",
            (InvitationKind::Answer, _) => "Invitation",
            _ => "Event",
        };
        Some(view! {
            <div class="invite-cards">
                <section
                    class="invite-card"
                    class=("invite-card--on-calendar", on_calendar)
                    aria-label="Calendar invitation"
                >
                    <div class="invite-card__head">
                        <span class="invite-card__glyph"><Glyph icon=Icon::Calendar size=18 /></span>
                        <div class="invite-card__body">
                            <span class="invite-card__eyebrow">{eyebrow}</span>
                            <span class="invite-card__title">{event.title.clone()}</span>
                            <div class="invite-card__meta">{about.collect_view()}</div>
                        </div>
                    </div>
                    <div class="invite-card__actions">
                        {actions}
                        {move || error.get().map(|why| view! {
                            <span class="invite-card__error" role="alert">{why}</span>
                        })}
                    </div>
                </section>
            </div>
        })
    }
}

/// Why the card is not what a person may expect.
fn hint(invitation: &Invitation) -> Option<&'static str> {
    let news = invitation.news;
    Some(match invitation.kind {
        InvitationKind::Cancelled if invitation.one_date => "The organizer cancelled this date.",
        InvitationKind::Cancelled => "The organizer cancelled this event.",
        _ if invitation.outdated => "The calendar has a newer version of this event.",
        _ if invitation.first_only => {
            "It repeats in a way that Nuvora cannot follow. Only the first date is added."
        }
        _ if invitation.one_date => "This changes one date of an event that repeats.",
        InvitationKind::Answer if news => "The organizer changed this event.",
        InvitationKind::Own => "You organise this event.",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_calendar_file_is_known_by_its_type_or_its_name() {
        let file = |id, kind: Option<&str>, name: Option<&str>| AttachmentMeta {
            id,
            mime_type: kind.map(str::to_owned),
            filename: name.map(str::to_owned),
            ..AttachmentMeta::default()
        };
        let picture = file(1, Some("image/png"), Some("plan.png"));
        let named = file(2, Some("application/octet-stream"), Some("Invite.ICS"));
        let typed = file(3, Some("text/calendar"), None);
        assert_eq!(
            calendar_file(&[picture.clone(), named, typed.clone()]),
            Some(2)
        );
        assert_eq!(calendar_file(&[picture.clone(), typed]), Some(3));
        assert_eq!(calendar_file(&[picture]), None);
    }
}
