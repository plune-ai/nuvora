//! Prints what the interface would list from a snapshot, for `test/rust-mail-parity.test.ts`.

use nuvora_store::{InboxRow, Lane, MailStore, SearchFilters, StoreError};
use serde_json::{Map, json};

fn pages(store: &MailStore, account: Option<i64>) -> Result<Vec<Vec<InboxRow>>, StoreError> {
    let mut result = Vec::new();
    let mut cursor = None;
    loop {
        let page = store.inbox_page(account, cursor, 1)?;
        if !page.rows.is_empty() {
            result.push(page.rows);
        }
        let Some(next) = page.next else { break };
        cursor = Some(next);
    }
    Ok(result)
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let path = args.next().ok_or("expected a snapshot path")?;
    let today: i64 = args.next().ok_or("expected the start of today")?.parse()?;
    let store = MailStore::open_snapshot(path)?;
    let search = SearchFilters {
        account_id: Some(1),
        folder_id: Some(1),
        date_from: Some(100),
        date_to: Some(400),
        has_attachments: true,
    };
    let message = store.message(1)?.ok_or("fixture message missing")?;
    let accounts = store.list_accounts()?;
    let mut folders = Map::new();
    for folder in accounts.iter().flat_map(|account| &account.folders) {
        folders.insert(folder.id.to_string(), json!(store.list_folder(folder.id)?));
    }
    let mut lanes = Map::new();
    for lane in Lane::ALL {
        let name = json!(lane).as_str().unwrap_or_default().to_owned();
        let scopes = [
            store.list_lane(lane, None, today)?,
            store.list_lane(lane, Some(1), today)?,
        ];
        lanes.insert(name, json!(scopes));
    }
    println!(
        "{}",
        json!({
            "accounts": accounts,
            "folders": folders,
            "label": store.list_label(1)?,
            "lanes": lanes,
            "laneCounts": store.lane_counts(today)?,
            "thread": store.thread_messages(1)?,
            "draft": store.message(8)?.and_then(|m| m.text),
            "inbox": store.list_inbox(None)?,
            "scopedInbox": store.list_inbox(Some(1))?,
            "inboxPages": pages(&store, None)?,
            "scopedInboxPages": pages(&store, Some(1))?,
            "search": store.search_messages("Quart repo", &search)?,
            "files": {
                "all": store.search_attachments("report", &SearchFilters::default())?,
                "type": store.search_attachments("pdf", &SearchFilters::default())?,
                "filtered": store.search_attachments("report", &search)?,
            },
            "plain": {
                "accountId": message.account_id, "subject": message.subject,
                "bodyText": message.text, "bodyFetched": message.fetched
            },
        })
    );
    Ok(())
}
