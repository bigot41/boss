![Boss: Stuck on a line? Ask Boss.](./public/og.jpg)

# Boss

A reading app for books, articles and PDFs. Select any line, ask a question, and get a cited answer in the margin. Or press play and listen. It runs on free AI models.

## What it does

- **Ask while you read.** Explain, define, simplify, fact-check or question any passage. Answers point back to the paragraphs they come from.
- **Free AI.** It uses OpenRouter's free models. Anyone can connect their own key, even on a free account with 50 requests a day: about three new books and ten questions.
- **Read aloud.** Free voices that follow along word by word, with a sleep timer, speed control and lock-screen buttons.
- **PDF, EPUB and web articles.** Broken lines are rejoined, scan errors are fixed, and the contents list is tidied.
- **Works offline**, and syncs books, notes and your place between devices when you sign in.
- **Android app** (Capacitor) that keeps reading with the screen off.

## Run your own

You need Node 22 or newer.

1. Clone this repo and run `npm install`.
2. Copy `.env.example` to `.env.local` and fill in:
   - `OPENROUTER_API_KEY`: from [OpenRouter](https://openrouter.ai/keys)
   - `DATABASE_URL`: from [Neon](https://neon.tech), for sync
   - `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY`: from [Clerk](https://clerk.com), for sign-in
3. Create the tables: `npm run db:migrate`
4. Start it: `npm run dev`, then open http://localhost:3100

To put it online, deploy to Vercel and add the same variables there. Then sign in once and put your Clerk user id in `GLOSS_OWNER_IDS`, so only you can spend your AI key. Everyone else can use their own.

Some names in the code still say "gloss". Saved books and settings depend on them.

### Android app

Set `BOSS_URL` in `.env.local` to your site's address, run `npx cap sync android`, then `gradlew assembleDebug` in `android/`.

## Tests

`npm test` and `npm run lint`.

## Credit

Boss was inspired by [Gloss](https://github.com/Nutlope/gloss) by [Hassan El Mghari](https://github.com/Nutlope), and started from its code. I took a lot of inspiration from his build, then made it my own.

## License

[MIT](./LICENSE): use it, change it and share it, as long as you keep the copyright notice. If you fork Boss, please link back here.

The MIT license covers my work on Boss. The parts that come from Gloss belong to their author, and Gloss has no license file at the time of writing.
