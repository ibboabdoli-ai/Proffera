"use client";

import { ChevronLeft, ChevronRight, UtensilsCrossed } from "lucide-react";
import { useId, useRef, useState, type PointerEvent } from "react";
import styles from "./dish-carousel.module.css";

type CarouselDish = { id: string; name: string; description: string; photo: string | null };
const wrap = (index: number, length: number) => ((index % length) + length) % length;

export function DishCarousel({ dishes, lang }: { dishes: CarouselDish[]; lang: "sv" | "en" }) {
  const titleId = useId();
  const [index, setIndex] = useState(0);
  const start = useRef<{ id: number; x: number; y: number } | null>(null);
  const count = dishes.length;
  if (count < 2) return null;
  const active = wrap(index, count);
  const dish = dishes[active];
  if (!dish) return null;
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
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        move(event.key === "ArrowLeft" ? -1 : 1);
      }}
    >
      <h3 id={titleId} className={styles.label}>{sv ? "Upptäck menyn" : "Explore the menu"}</h3>
      <div className={styles.stage} onPointerDown={begin} onPointerUp={finish} onPointerCancel={() => { start.current = null; }} aria-hidden="true">
        <div className={styles.orbit} />
        {neighbors.map((offset) => {
          const item = dishes[wrap(active + offset, count)];
          if (!item) return null;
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
      <div aria-live="polite" aria-atomic="true">
        <div className={styles.controls}>
          <button type="button" onClick={() => move(-1)} aria-label={sv ? "Föregående rätt" : "Previous dish"}><ChevronLeft aria-hidden="true" size={22} /></button>
          <div className={styles.caption}>
            <div className={styles.name}>{dish.name}</div>
            <div className={styles.count}>{active + 1} / {count}</div>
          </div>
          <button type="button" onClick={() => move(1)} aria-label={sv ? "Nästa rätt" : "Next dish"}><ChevronRight aria-hidden="true" size={22} /></button>
        </div>
        {dish.description && <p className={styles.description}>{dish.description}</p>}
      </div>
      <p className={styles.hint}>{sv ? "Svep eller använd knapparna" : "Swipe or use the buttons"}</p>
    </section>
  );
}
