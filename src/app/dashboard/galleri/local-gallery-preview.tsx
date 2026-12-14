"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";

type Preview = {
  url: string;
  type: string;
  title: string;
  caption: string;
  alt: string;
  style: string;
};

export function LocalGalleryPreview({ english, children }: { english: boolean; children: ReactNode }) {
  const [media, setMedia] = useState<Preview | null>(null);
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => () => { if (media) URL.revokeObjectURL(media.url); }, [media]);

  function showDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const file = data.get("file");
    const fileInput = form.elements.namedItem("file") as HTMLInputElement;
    if (!(file instanceof File) || !file.size || file.size > 4 * 1024 * 1024 || !fileInput.accept.split(",").includes(file.type)) {
      setError(true);
      return;
    }
    setError(false);
    setVisible(false);
    setMedia({
      url: URL.createObjectURL(file),
      type: file.type,
      title: String(data.get("title") || file.name),
      caption: String(data.get("caption") || ""),
      alt: String(data.get("alt_text") || file.name),
      style: String(data.get("display_style") || "grid"),
    });
    form.reset();
  }

  return <div className="mt-5 grid gap-4">
    <p className="text-sm text-ink-muted">{english
      ? "Test a gallery draft and its visibility on this device. The file stays on this device and never appears in the public gallery."
      : "Prova ett galleriutkast och dess synlighet på enheten. Filen stannar på enheten och visas aldrig i det publika galleriet."}</p>
    <form method="dialog" onSubmit={showDraft} className="grid gap-4 lg:grid-cols-2">
      {children}
      <button className="min-h-11 w-fit rounded-control bg-brand-deep px-5 font-bold text-white">{english ? "Preview as draft" : "Förhandsvisa som utkast"}</button>
    </form>
    {error ? <p role="alert">{english ? "Choose a supported image or video up to 4 MB." : "Välj en bild eller video i ett godkänt format på högst 4 MB."}</p> : null}
    {media ? <figure className="grid gap-2 rounded-card border border-line p-4">
      {media.type.startsWith("video/")
        ? <video src={media.url} controls playsInline preload="metadata" aria-label={media.alt} className="max-h-72 max-w-full" />
        // A temporary device-local Blob URL cannot go through Next's image optimizer.
        // eslint-disable-next-line @next/next/no-img-element
        : <img src={media.url} alt={media.alt} className="max-h-72 max-w-full object-contain" />}
      <figcaption className="grid gap-1 break-words text-sm">
        <strong>{media.title}</strong>
        <span>{media.caption}</span>
        <span>{media.style} · {visible ? (english ? "Visible in preview" : "Synlig i förhandsvisningen") : (english ? "Local draft" : "Lokalt utkast")}</span>
      </figcaption>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="rounded-control border border-line px-4 py-2" onClick={() => setVisible(!visible)}>
          {visible ? (english ? "Hide preview" : "Dölj förhandsvisning") : (english ? "Preview publication" : "Förhandsvisa publicering")}
        </button>
        <button type="button" className="rounded-control border border-line px-4 py-2" onClick={() => setMedia(null)}>{english ? "Delete local draft" : "Ta bort lokalt utkast"}</button>
      </div>
    </figure> : null}
  </div>;
}
