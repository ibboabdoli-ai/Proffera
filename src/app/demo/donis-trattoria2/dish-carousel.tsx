"use client";

import { ChevronLeft, ChevronRight, UtensilsCrossed } from "lucide-react";
import { useEffect, useId, useRef, useState, type PointerEvent } from "react";
import styles from "./dish-carousel.module.css";

type CarouselDish = { id: string; name: string; description: string; photo: string | null };
const wrap = (index: number, length: number) => ((index % length) + length) % length;

// The menu editor stores the optional country prefix in the localized dish name.
function splitName(name: string) {
  const match = name.match(/^([\p{Lu} ]+) – (.+)$/u);
  return match ? { country: match[1], title: match[2] } : { country: "", title: name };
}

export function DishCarousel({ dishes, lang }: { dishes: CarouselDish[]; lang: "sv" | "en" }) {
  const titleId = useId();
  const [index, setIndex] = useState(0);
  const start = useRef<{ id: number; x: number; y: number } | null>(null);
  const choices = useRef<HTMLDivElement>(null);
  const count = dishes.length;
  const active = count ? wrap(index, count) : 0;

  useEffect(() => {
    const row = choices.current;
    const button = row?.querySelector<HTMLButtonElement>('[aria-current="true"]');
    if (!row || !button) return;
    // Scroll only the country strip, never the outer page.
    row.scrollLeft = button.offsetLeft + (button.offsetWidth - row.clientWidth) / 2;
  }, [active, lang, count]);

  if (count < 2) return null;
  const dish = dishes[active];
  const { country, title } = splitName(dish.name);
  const sv = lang === "sv";
  const move = (direction: number) => setIndex((previous) => wrap(previous + direction, count));
  const neighbors = count > 2 ? [-1, 0, 1] : [0, 1];

  function begin(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    start.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function finish(event: PointerEvent<HTMLDivElement>) {
    const origin = start.current;
    start.current = null;
    if (!origin || origin.id !== event.pointerId) return;
    const dx = event.clientX - origin.x;
    const dy = event.clientY - origin.y;
    if (Math.abs(dx) >= 38 && Math.abs(dx) > 1.25 * Math.abs(dy)) move(dx < 0 ? 1 : -1);
  }

  return (
    <section
      className={styles.carousel}
      data-tone={active % 7}
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const step = event.key === "ArrowLeft" ? -1 : 1;
        if (choices.current?.contains(event.target as Node)) {
          const buttons = choices.current.querySelectorAll("button");
          const focused = Array.from(buttons).indexOf(event.target as HTMLButtonElement);
          const next = wrap(focused + step, count);
          buttons[next].focus({ preventScroll: true });
          setIndex(next);
        } else {
          move(step);
        }
      }}
    >
      <div className={styles.label}>{sv ? "Upptäck menyn" : "The European tasting menu"}</div>
      <h3 id={titleId} className={styles.heading}>
        {sv ? "En smak av " : "A taste of "}<em>{sv ? "Europa." : "Europe."}</em>
      </h3>
      <div className={styles.stage} onPointerDown={begin} onPointerUp={finish} onPointerCancel={() => { start.current = null; }} aria-hidden="true">
        <div className={styles.orbit} />
        {neighbors.map((offset) => {
          const item = dishes[wrap(active + offset, count)];
          return (
            <div className={styles.plate} data-position={offset} key={item.id}>
              {item.photo ? (
                /* eslint-disable-next-line @next/next/no-img-element -- uses existing CMS images and native lazy loading */
                <img src={item.photo} alt="" draggable={false} loading="lazy" decoding="async" />
              ) : (
                <UtensilsCrossed className={styles.placeholder} strokeWidth={1} />
              )}
            </div>
          );
        })}
      </div>
      <div className={styles.caption}>
        <div aria-live="polite" aria-atomic="true">
          <div className={styles.meta}>
            {country && <span>{country}</span>}
            <span>{String(active + 1).padStart(2, "0")} {sv ? "av" : "of"} {String(count).padStart(2, "0")}</span>
          </div>
          <h4 className={styles.name}>{title}</h4>
          {dish.description && <p className={styles.description}>{dish.description}</p>}
        </div>
        <div className={styles.controls}>
          <button type="button" onClick={() => move(-1)} aria-label={sv ? "Föregående rätt" : "Previous dish"}><ChevronLeft aria-hidden="true" size={26} /></button>
          <button type="button" onClick={() => move(1)} aria-label={sv ? "Nästa rätt" : "Next dish"}><ChevronRight aria-hidden="true" size={26} /></button>
        </div>
      </div>
      <div ref={choices} className={styles.choices} role="group" aria-label={sv ? "Välj rätt" : "Choose a dish"}>
        {dishes.map((item, i) => {
          const prefix = splitName(item.name).country;
          return (
            <button type="button" key={item.id} aria-current={i === active} aria-label={item.name} onClick={() => setIndex(i)}>
              {prefix ? prefix[0] + prefix.slice(1).toLocaleLowerCase(lang) : item.name}
            </button>
          );
        })}
      </div>
    </section>
  );
}
