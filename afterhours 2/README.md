# AFTERHOURS

A responsive, Supabase-backed community forum with discussions, replies, likes, private messages, reports, moderation, member accounts, reputation, custom flair, saved discussions, and profile pictures. The interface uses an original graphite-and-brass style inspired by compact forum layouts.

## Database setup

For a fresh Supabase project, run these SQL files in order from **Supabase → SQL Editor**:

1. `supabase/migrations/001_forum.sql`
2. `supabase/migrations/002_polish_security.sql`
3. `supabase/migrations/003_themes_avatars_flair_bookmarks.sql`

For the existing AFTERHOURS project, run `003_themes_avatars_flair_bookmarks.sql` after `001_forum.sql` and `002_polish_security.sql` are installed. Migrations 002 and 003 add reputation, server-side write limits, account controls, distinct Owner/Admin/Moderator roles, profile pictures and flair, and private saved discussions. Before migration 003, create a public bucket in Supabase Storage with ID `afterhours-profile-pics-v1`, a 2 MB limit, and only PNG/JPEG MIME types. Public profile pictures can be viewed by anyone who has the image URL. Do not run it against a different project without reviewing the SQL first.

In **Authentication → URL Configuration**, set the Site URL to the production Vercel URL and add any preview URLs you use to Redirect URLs. Email confirmation can stay off, as requested. Vercel's domain can be connected later.

The site owner profile is `yatharthtn` / `yathudon`. Migration 003 promotes that username to Owner if the profile already exists. In a fresh project, create that account, then run this once in SQL Editor:

```sql
update public.profiles
set role = 'owner', display_name = 'yathudon'
where username = 'yatharthtn';
```

Verify that one row was updated. Never put a Supabase service-role key or database password in this site.

## Vercel deployment

The site is static: no build step or server environment variables are needed. `config.js` contains only the Supabase project URL and browser-safe publishable key. Deploy this folder as the Vercel project root. `vercel.json` supplies browser security headers, including a Content Security Policy.

## Security model and limits

- All forum tables use PostgreSQL Row Level Security. Admin and moderator actions are checked by database functions.
- Account edits are limited to display name, bio, flair, and controlled avatar fields. Role and username cannot be changed from the public client.
- Pinning, locking, resolving reports, and removing members are server-checked actions. Only the owner can remove an admin; the owner account cannot be removed through the forum.
- Private messages are visible only to the sender and recipient.
- PostgreSQL write limits slow repeated discussions, replies, messages, and reports from one account. Supabase Auth should also retain its built-in abuse protection and rate limits.
- Public discussion text and member names are escaped before display. Preset avatars avoid exposing visitors to arbitrary third-party image URLs.
- Reputation is derived from posts, replies, and likes. It is cosmetic and must not grant access or moderation powers.
- Avatar images are re-encoded in the browser, limited to 2 MB, and restricted by Storage to PNG/JPEG content. Avatar paths are limited to each member’s own UUID folder. Public avatar URLs are visible to anyone who has them.
- Custom flair is escaped plain text, capped at 32 characters, and stored separately from server-assigned role badges.
- Saved discussions are private to each signed-in member. Dark/light theme preference is stored in that browser.

This reduces common abuse paths; no public website can be guaranteed immune to attacks. Review Supabase Auth, project access, database backups, and Vercel billing settings periodically.

The font files and Supabase JavaScript client load from Google Fonts and esm.sh, so browsers need internet access for those resources.
