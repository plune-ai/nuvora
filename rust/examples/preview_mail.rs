use nuvora_core::{InboxCursor, InboxRow, SearchFilters, demo::synthetic_mailbox};
use serde_json::{Value, json};

fn summary(row: InboxRow) -> Value {
    json!({ "id": row.id, "subject": row.subject, "from": row.from_name })
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let store = synthetic_mailbox()?;
    let inbox = |after| -> Result<Value, nuvora_core::StoreError> {
        // One per page lets the tiny synthetic mailbox exercise paging.
        let page = store.inbox_page(Some(1), after, 1)?;
        Ok(json!({
            "rows": page.rows.into_iter().map(summary).collect::<Vec<_>>(),
            "next": page.next.map(|c| json!({ "id": c.id, "date": c.date }))
        }))
    };
    let result = match args.as_slice() {
        [cmd] if cmd == "inbox" => inbox(None)?,
        [cmd, id, date] if cmd == "inbox" => inbox(Some(InboxCursor {
            id: id.parse()?,
            date: if date == "null" {
                None
            } else {
                Some(date.parse()?)
            },
        }))?,
        [cmd, query] if cmd == "search" && query.chars().count() <= 200 => {
            let filters = SearchFilters {
                account_id: Some(1),
                ..Default::default()
            };
            json!(
                store
                    .search_messages(query, &filters)?
                    .into_iter()
                    .map(summary)
                    .collect::<Vec<_>>()
            )
        }
        [cmd, id] if cmd == "read" => {
            let message = store.read_plain_message(1, id.parse()?)?;
            match message {
                Some(m) => json!({ "id": m.id, "subject": m.subject, "body": m.body_text }),
                None => Value::Null,
            }
        }
        _ => return Err("expected inbox [<id> <date|null>], search <text>, or read <id>".into()),
    };
    println!("{result}");
    Ok(())
}
