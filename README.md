# wat

Cloudflare Worker that serves a WAT group's timetable as an iCalendar feed:

```
https://wat.peciak.xyz/api/calendar/<group id>
```

Query parameters filter lessons by `name`, `type`, `teacher`, `date` or `data` (the room), compared case-insensitively. `key=value` keeps matching lessons, `key!=value` drops them. For example `?type=Wykład` returns only lectures, `?type!=Wykład` everything else. Other parameters are ignored.

The plan comes from [watplan.me](https://watplan.me) (`/api/plan/<group id>`), not from planzajec.wcy.wat.edu.pl, which blocks automated clients. A plan is reused for 15 minutes, then revalidated with its ETag. The last good plan is kept in the Cache API and served while watplan.me is unavailable; with nothing stored the feed answers 502. Unknown groups answer 404.

## Development

```bash
npm install
npm test           # node --test, Node 22.18 / 23.6 or newer
npm run typecheck
npm run dev        # wrangler dev on http://localhost:8787
npm run deploy     # wrangler deploy, after wrangler login
```
