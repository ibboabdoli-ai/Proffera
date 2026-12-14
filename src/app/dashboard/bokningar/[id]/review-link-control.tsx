"use client";

import { useState, useTransition } from "react";

import { useRouter } from "next/navigation";
import { generateReviewLink, resetReviewBooking } from "./review-link-action";

export function ReviewLinkControl({ english }: { english: boolean }) {
  const router = useRouter();
  const [link, setLink] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [pending, startTransition] = useTransition();
  const [resetMessage, setResetMessage] = useState("");

  function reset() {
    setResetMessage("");
    startTransition(async () => {
      try {
        const restored = await resetReviewBooking();
        setResetMessage(restored
          ? (english ? "The test booking is available again." : "Testbokningen går att använda igen.")
          : (english ? "Only a cancelled or past test booking can be restored to an available time." : "Endast en avbokad eller passerad testbokning kan återställas till en ledig tid."));
        if (restored) router.refresh();
      } catch {
        setResetMessage(english ? "Could not restore the test booking." : "Testbokningen kunde inte återställas.");
      }
    });
  }

  function generate() {
    setLink(null);
    setFailed(false);
    startTransition(async () => {
      try {
        const result = await generateReviewLink();
        setLink(result);
        setFailed(!result);
      } catch {
        setFailed(true);
      }
    });
  }

  return (
    <section className="space-y-3 rounded-card border border-line bg-surface p-5 text-ink">
      <h2 className="text-xl font-bold">{english ? "Test booking link" : "Länk till testbokning"}</h2>
      <p>{english
        ? "Generate a link to view, reschedule or cancel this test booking in My bookings. The link is valid for 30 days."
        : "Skapa en länk för att visa, boka om eller avboka testbokningen i Mina bokningar. Länken gäller i 30 dagar."}</p>
      <button type="button" disabled={pending} onClick={generate} className="rounded-control bg-brand-deep px-4 py-2 font-semibold text-white">
        {english ? "Generate link" : "Skapa länk"}
      </button>
      <button type="button" disabled={pending} onClick={reset} className="ml-2 rounded-control border border-line px-4 py-2 font-semibold">
        {english ? "Restore cancelled or past test booking" : "Återställ avbokad eller passerad testbokning"}
      </button>
      {resetMessage && <p role="status">{resetMessage}</p>}
      {failed && <p role="alert">{english ? "The test booking link is unavailable." : "Länken till testbokningen är inte tillgänglig."}</p>}
      {link && <label className="block font-semibold">
        {english ? "Copy the link and paste it into My bookings" : "Kopiera länken och klistra in den i Mina bokningar"}
        <input readOnly type="text" value={link} onFocus={event => event.currentTarget.select()} autoCapitalize="none" spellCheck={false} className="mt-2 block w-full rounded-control border border-line p-3 text-base" />
      </label>}
    </section>
  );
}
