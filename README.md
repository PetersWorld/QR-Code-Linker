# QR Code Linker

A small static web app that combines several links into **one QR code**.

Add your links, and the app creates a QR code. When someone scans it, they get a simple page that lists every link as a button.

## How it works

- A QR code can only hold one piece of data, so the app puts all your links into the URL of its own page (`index.html#d=...`, Base64-encoded JSON).
- When that URL is opened, the app sees the data in the URL hash and shows the list of links instead of the editor.
- There is no server or database. The links live only in the QR code and its URL. Pages opened from a scanned QR code are public and need no account.
- There is also a **plain text** option that puts the links straight into the QR code as text. It needs no hosting, but some phone scanners won't make the links tappable.

Features: page title, up to 20 links with optional labels, live preview, PNG/SVG download, copy link, and support for `http(s)`, `mailto:`, `tel:` and `sms:` links. It also has a dark mode and works on mobile.

## Sign in and sign up

The app has two modes, chosen by `config.js`:

- **Local mode** (default, `config.js` empty): accounts are stored only in the browser that created them (`localStorage`, salted PBKDF2 hashes). Nothing syncs and it is not real security.
- **Live mode** (Supabase filled in): real accounts with email confirmation, sessions that work on any device, and **saved codes** (Save, Open, Update, Delete) stored per account. Scanned pages still need no account and no server, because the links live inside the QR code.

## Go live with real accounts (Supabase, free tier)

1. Create a project at https://supabase.com (free plan is enough).
2. **SQL Editor → New query**: paste `supabase/schema.sql` and run it. This creates the `codes` table with row level security, so each person can only read and change their own codes.
3. **Project Settings → API**: copy the *Project URL* and the *anon public* key into `config.js`. Both are public by design. Never put the `service_role` key anywhere in this repo.
4. **Authentication → URL Configuration**: set *Site URL* to your live address (for example `https://petersworld.github.io/QR-Code-Linker/`) and add the same address to *Redirect URLs*. Add your custom domain here too if you use one.
5. **Authentication → Providers → Email**: keep *Confirm email* on. For real sending volume, add a custom SMTP sender under *Authentication → SMTP Settings*, because the built-in mailer is heavily rate limited.
6. Commit `config.js` and push. GitHub Pages redeploys in about a minute. Sign up on the live site to test.

Password reset: built in. "Forgot password?" on the sign in screen emails a one-time link that opens the "Choose a new password" screen. Make sure the Site URL and Redirect URLs from step 4 are set, or the link will not return to the app.

## Run locally

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

Opening `index.html` straight from disk also works for building codes. But a QR code made from a `file://` page points to your own computer, so phones can't open it. Host the app to share codes.

## Deploy (GitHub Pages)

1. Push this repository to GitHub.
2. Go to **Settings → Pages**, choose **Deploy from a branch**, and select the branch and `/ (root)`.
3. Open the Pages URL and make your QR codes there. Each code will point to that hosted page.

## Limits

The data is stored in the QR code itself, so more links and longer URLs make the code denser. The app shows an error when the data won't fit (about 2 KB). Keep the number of links small so the code scans easily.

## Credits

QR encoding by [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) (MIT, vendored in `vendor/qrcode.js`).
