export const metadata = { title: "Privacy, Boss" };

/** Local add-on: a plain privacy note (Google's consent screen links to it). */
export default function Privacy() {
  return (
    <main className="mx-auto max-w-[620px] px-6 py-16 text-[15px] leading-relaxed">
      <h1 className="mb-6 text-2xl font-semibold">Privacy</h1>
      <p className="mb-4">Boss is a personal reading app. Others may use it with their own OpenRouter key.</p>
      <p className="mb-4">
        Google Drive: when you connect Drive, Boss can see and change only the files it creates itself, in a folder named Gloss. It uses them to keep
        read-aloud audio in sync between your devices. It never reads your other files, and it shares nothing with anyone.
      </p>
      <p className="mb-4">Your books, notes and reading position are stored in Boss&apos;s own database so they sync between your devices. Nothing is sold or shared.</p>
      <p className="mb-4">
        Your own OpenRouter key: it is kept on your device only. Boss sends it to its server with each AI request, uses it for that request, and does not
        store it. The passages and questions in a request go to OpenRouter and the free models it runs. For listening, the text goes to the voice service you picked. To
        limit use, Boss counts requests by a scrambled form of your network address.
      </p>
      <p>To disconnect Drive, remove Boss (it may still be listed as Gloss) at myaccount.google.com/permissions.</p>
    </main>
  );
}
