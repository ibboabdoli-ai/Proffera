"use client";

import { useEffect, useState } from "react";

const states = {
  received: ["Vi har tagit emot din förfrågan.", "We have received your request."],
  invited: ["Företag har bjudits in. Vi väntar på svar.", "Companies have been invited. We are waiting for replies."],
  answered: ["Du har fått en offert. Kontrollera din e-post.", "You have received an offer. Check your email."],
  booked: ["Du har valt en offert.", "You have selected an offer."],
  completed: ["Uppdraget är slutfört.", "The job is complete."],
  cancelled: ["Förfrågan har avbrutits.", "The request was cancelled."],
  rejected: ["Förfrågan har avslagits.", "The request was declined."],
};

type Result = { reference: string; locale: string; status: keyof typeof states };

export default function QuoteStatusPage() {
  const [result, setResult] = useState<Result | null>(null);
  const [message, setMessage] = useState("Hämtar status … / Checking status …");
  useEffect(() => {
    const token = window.location.hash.slice(1);
    const unavailable = "Länken är ogiltig eller har gått ut. / Invalid or expired link.";
    const retry = "Försök igen senare. / Try again later.";
    const controller = new AbortController();
    async function check() {
      if (!/^[0-9a-f]{64}$/.test(token)) return setMessage(unavailable);
      try {
        const response = await fetch("/api/quote-status", {
          method: "POST", cache: "no-store", credentials: "omit", redirect: "error",
          headers: { Authorization: "Bearer " + token }, signal: controller.signal,
        });
        if (!response.ok) return setMessage(response.status === 404 ? unavailable : retry);
        setResult(await response.json() as Result);
      } catch {
        if (!controller.signal.aborted) setMessage(retry);
      }
    }
    void check();
    return () => controller.abort();
  }, []);
  const en = result?.locale === "en";
  return (
    <main className="mx-auto max-w-xl px-6 py-20" lang={en ? "en" : "sv"}>
      <h1 className="text-3xl font-bold text-[#102a53]">{en ? "Your request" : "Din offertförfrågan"}</h1>
      <section className="mt-6 rounded-2xl border border-[#cedbd1] bg-white p-6" aria-live="polite">
        {result && <p className="mb-3 text-sm font-bold text-[#17452f]">{result.reference}</p>}
        <p>{result ? states[result.status][en ? 1 : 0] : message}</p>
      </section>
    </main>
  );
}
