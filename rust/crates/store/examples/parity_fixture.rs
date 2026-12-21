use nuvora_store::{InboxRow, MailStore, SearchFilters};
use serde_json::{Value, json};

fn row(row: InboxRow) -> Value {
    json!({
        "id": row.id, "accountId": row.account_id, "threadId": row.thread_id,
        "subject": row.subject, "fromName": row.from_name, "fromAddress": row.from_address,
        "date": row.date, "seen": row.seen, "flagged": row.flagged,
        "hasAttachments": row.has_attachments, "snippet": row.snippet
    })
}

fn pages(
    store: &MailStore,
    account: Option<i64>,
) -> Result<Vec<Vec<Value>>, nuvora_store::StoreError> {
    let mut result = Vec::new();
    let mut cursor = None;
    loop {
        let page = store.inbox_page(account, cursor, 1)?;
        if !page.rows.is_empty() {
            result.push(page.rows.into_iter().map(row).collect());
        }
        let Some(next) = page.next else { break };
        cursor = Some(next);
    }
    Ok(result)
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let path = std::env::args_os()
        .nth(1)
        .ok_or("expected synthetic snapshot path")?;
    let store = MailStore::open_snapshot(path)?;
    let search = SearchFilters {
        account_id: Some(1),
        folder_id: Some(1),
        date_from: Some(100),
        date_to: Some(400),
        has_attachments: true,
    };
    let message = store
        .read_plain_message(1, 1)?
        .ok_or("fixture message missing")?;
    let profile = store.list_accounts()?.into_iter().map(|account| {
        let folders = store.list_folders(account.id)?.into_iter().map(|folder| {
            let messages = store.list_folder(folder.id)?.into_iter().map(row).collect::<Vec<_>>();
            Ok(json!({ "id": folder.id, "name": folder.name, "unread": folder.unread, "messages": messages }))
        }).collect::<Result<Vec<_>, nuvora_store::StoreError>>()?;
        Ok(json!({ "id": account.id, "email": account.email, "folders": folders }))
    }).collect::<Result<Vec<_>, nuvora_store::StoreError>>()?;
    let draft = store.read_plain_message(1, 8)?.and_then(|m| m.body_text);
    println!(
        "{}",
        json!({
            "profile": profile,
            "draft": draft,
            "inbox": store.list_inbox(None)?.into_iter().map(row).collect::<Vec<_>>(),
            "scopedInbox": store.list_inbox(Some(1))?.into_iter().map(row).collect::<Vec<_>>(),
            "inboxPages": pages(&store, None)?,
            "scopedInboxPages": pages(&store, Some(1))?,
            "search": store.search_hits("Quart repo", &search)?.into_iter().map(|hit| {
                let mut value = row(hit.message);
                value["highlight"] = json!(hit.highlight);
                value
            }).collect::<Vec<_>>(),
            "plain": { "id": message.id, "accountId": message.account_id, "subject": message.subject,
                       "bodyText": message.body_text, "bodyFetched": message.body_fetched },
            "wrongAccount": store.read_plain_message(2, 1)?.is_some()
        })
    );
    Ok(())
}
