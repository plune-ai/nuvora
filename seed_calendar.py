"""Seed test calendar events into the Nuvora dev DB so views can be screenshotted."""
import sqlite3
from datetime import datetime

DB = r'C:\Users\eleon\AppData\Roaming\nuvora\mailbird.db'
ACCOUNT = 1

def ms(y, m, d, hh=0, mm=0):
    return int(datetime(y, m, d, hh, mm).timestamp() * 1000)

# (title, description, location, start, end, all_day, status, attendees_json, my_rsvp)
events = [
    # Week of 7-13 Sep 2026
    ('Standup', None, None, ms(2026,9,7,9,0), ms(2026,9,7,9,15), 0, 'confirmed', '[]', None),
    ('Vendor call', None, None, ms(2026,9,7,10,0), ms(2026,9,7,11,0), 0, 'cancelled', '[]', None),
    ('Anna out of office', None, None, ms(2026,9,8,0,0), ms(2026,9,9,0,0), 1, 'confirmed', '[]', None),
    ('Release freeze', None, None, ms(2026,9,9,0,0), ms(2026,9,10,0,0), 1, 'confirmed', '[]', None),
    ('Design review', 'Discuss the new calendar panel', 'Studio, room 2', ms(2026,9,9,10,0), ms(2026,9,9,11,0), 0, 'confirmed',
     '[{"email":"anna@work.io","name":"Anna","partStat":"accepted"}]', 'accepted'),
    ('1:1 with Maria', None, None, ms(2026,9,9,14,0), ms(2026,9,9,14,30), 0, 'confirmed',
     '[{"email":"maria@work.io","name":"Maria","partStat":"needs-action"}]', None),
    ('Morning triage', None, None, ms(2026,9,9,8,30), ms(2026,9,9,8,45), 0, 'confirmed', '[]', None),
    ('Calendar panel review', None, 'Meet link', ms(2026,9,10,10,0), ms(2026,9,10,11,30), 0, 'confirmed', '[]', None),
    ('School pickup', None, None, ms(2026,9,11,17,0), ms(2026,9,11,17,30), 0, 'confirmed', '[]', None),
    ('Dentist', None, None, ms(2026,9,12,15,0), ms(2026,9,12,15,30), 0, 'confirmed', '[]', None),
    # Rest of the month for the month view
    ('Invoices due', None, None, ms(2026,9,1,0,0), ms(2026,9,2,0,0), 1, 'confirmed', '[]', None),
    ('Team lunch', None, None, ms(2026,9,3,12,30), ms(2026,9,3,13,30), 0, 'confirmed', '[]', None),
    ('Quarterly review', None, None, ms(2026,9,16,10,0), ms(2026,9,16,11,0), 0, 'confirmed', '[]', None),
    ('Trip to Lviv', None, None, ms(2026,9,19,0,0), ms(2026,9,20,0,0), 1, 'confirmed', '[]', None),
    ('Release 1.2', None, None, ms(2026,9,25,0,0), ms(2026,9,26,0,0), 1, 'confirmed', '[]', None),
    ('Design review', None, 'Studio, room 2', ms(2026,9,17,10,0), ms(2026,9,17,11,0), 0, 'confirmed', '[]', None),
    ('1:1 with Maria', None, None, ms(2026,9,23,14,0), ms(2026,9,23,14,30), 0, 'confirmed', '[]', None),
    ('Standup', None, None, ms(2026,9,14,9,0), ms(2026,9,14,9,15), 0, 'confirmed', '[]', None),
    ('Standup', None, None, ms(2026,9,21,9,0), ms(2026,9,21,9,15), 0, 'confirmed', '[]', None),
    ('Standup', None, None, ms(2026,9,28,9,0), ms(2026,9,28,9,15), 0, 'confirmed', '[]', None),
]

db = sqlite3.connect(DB)
cur = db.cursor()
cur.execute('DELETE FROM calendar_events')
for i, (title, desc, loc, s, e, allday, status, att, rsvp) in enumerate(events, 1):
    cur.execute(
        '''INSERT INTO calendar_events
           (account_id, uid, title, description, location, start_ms, end_ms, all_day,
            status, organizer_email, organizer_name, attendees, my_rsvp)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)''',
        (ACCOUNT, f'seed-{i}', title, desc, loc, s, e, allday, status,
         None, None, att, rsvp))
db.commit()
print('seeded', len(events), 'events')
db.close()
