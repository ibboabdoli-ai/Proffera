"use client";

import {
  ArrowRight,
  CalendarDays,
  ChevronDown,
  Clock3,
  Heart,
  Camera,
  Mail,
  MapPin,
  Menu,
  Navigation,
  Phone,
  ShoppingBag,
  UtensilsCrossed,
  UsersRound,
  Waves,
  Wine,
  X,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  DONIS_LUXURY_FALLBACK_IMAGES,
  DONIS_LUXURY_FALLBACK_SITE,
} from "@/lib/donis-luxury-fallback";
import { defaultPlatePhotos, EUROPE_CATEGORY_ID } from "@/lib/donis-rotating-menu";
import type { RestaurantSite } from "@/lib/restaurant-site-schema";

import { DishCarousel } from "./dish-carousel";

type Lang = "sv" | "en";
type Dish = RestaurantSite["dishes"][number];
type GalleryKind = RestaurantSite["media"]["gallery"][number]["kind"];

const heroFallback =
  "https://www-static.restaurangkungsholmen.se/wp-content/uploads/2025/05/donis-pizzorny.jpg";
const FEATURED_PRIORITY = [
  "diavola",
  "tagliatelle al ragu",
  "spaghetti con scampi e zucchini",
  "arrabiata con burrata",
];

const ENGLISH_DISH_NAMES: Record<string, string> = {
  "oliver": "Olives",
  "vitlöksbröd": "Garlic Bread",
  "bearnaisesås": "Béarnaise Sauce",
  "vitlökssås": "Garlic Sauce",
  "bbq sås": "BBQ Sauce",
  "loka naturell 33cl": "Loka Natural 33cl",
  "loka citron 33cl": "Loka Lemon 33cl",
  "loka jordgubb & granatäpple": "Loka Strawberry & Pomegranate",
  "loka päron": "Loka Pear",
  "lemonad": "Lemonade",
};

const copy = {
  sv: {
    about: "Om oss",
    menu: "Meny",
    gallery: "Galleri",
    contact: "Kontakt",
    language: "Språk",
    openMenu: "Öppna meny",
    closeMenu: "Stäng meny",
    eyebrow: "Äkta italiensk mat",
    viewMenu: "Se menyn",
    order: "Beställ online",
    book: "Boka bord",
    featureTaste: "Äkta italienska smaker",
    featureFamily: "Familjär atmosfär",
    featureWater: "Vid vattnet i Hornsberg",
    featureWine: "Utvalda viner",
    featureWelcome: "Välkommen alltid",
    featuredKicker: "Utvalda favoriter",
    featuredTitle: "Från köket",
    aboutKicker: "Om oss",
    aboutCta: "Se restaurangen",
    menuKicker: "Vår meny",
    menuTitle: "Något för alla smaker",
    menuIntro:
      "Antipasti, färsk pasta, surdegspizza, utvalda huvudrätter och drycker.",
    menuFallbackNote:
      "Utbud och priser kan ändras. Restaurangen uppdaterar aktuell meny.",
    noMenu:
      "Menyn publiceras snart. Kontakta restaurangen för aktuella rätter och priser.",
    galleryKicker: "Galleri",
    galleryTitle: "En smak av Doni’s",
    galleryIntro:
      "Mat, detaljer och stämning från Doni’s vid Hornsbergs Strand.",
    all: "Alla",
    kindFood: "Mat",
    kindInterior: "Restaurangen",
    kindExterior: "Vid vattnet",
    kindAtmosphere: "Stämning",
    kindFamily: "Familj",
    contactKicker: "Kontakt",
    contactTitle: "Välkommen till oss",
    contactBody:
      "Njut av god mat, vackra omgivningar och en avslappnad atmosfär vid Hornsbergs Strand. Boka bord, ring oss eller kom förbi.",
    hours: "Öppettider",
    closed: "Stängt",
    call: "Ring oss",
    directions: "Hitta hit",
    map: "Karta",
    address: "Adress",
    phone: "Telefon",
    email: "E-post",
    instagram: "Instagram",
    follow: "Följ oss",
    mapTitle: "Doni’s Trattoria på Hornsbergs Strand",
    footerLine: "Italienska smaker vid Hornsbergs Strand.",
  },
  en: {
    about: "About",
    menu: "Menu",
    gallery: "Gallery",
    contact: "Contact",
    language: "Language",
    openMenu: "Open menu",
    closeMenu: "Close menu",
    eyebrow: "Authentic Italian food",
    viewMenu: "View menu",
    order: "Order online",
    book: "Book a table",
    featureTaste: "Authentic Italian flavours",
    featureFamily: "Family atmosphere",
    featureWater: "By the water in Hornsberg",
    featureWine: "Selected wines",
    featureWelcome: "Always welcome",
    featuredKicker: "Selected favourites",
    featuredTitle: "From the kitchen",
    aboutKicker: "About",
    aboutCta: "Explore the restaurant",
    menuKicker: "Our menu",
    menuTitle: "Something for every taste",
    menuIntro:
      "Antipasti, fresh pasta, sourdough pizza, selected mains and drinks.",
    menuFallbackNote:
      "Selection and prices may change. The restaurant maintains the current menu.",
    noMenu:
      "The menu will be published soon. Contact the restaurant for current dishes and prices.",
    galleryKicker: "Gallery",
    galleryTitle: "A taste of Doni’s",
    galleryIntro:
      "Food, details and atmosphere from Doni’s by Hornsbergs Strand.",
    all: "All",
    kindFood: "Food",
    kindInterior: "Restaurant",
    kindExterior: "By the water",
    kindAtmosphere: "Atmosphere",
    kindFamily: "Family",
    contactKicker: "Contact",
    contactTitle: "Welcome to Doni’s",
    contactBody:
      "Enjoy good food, beautiful surroundings and a relaxed atmosphere by Hornsbergs Strand. Book a table, call us or simply stop by.",
    hours: "Opening hours",
    closed: "Closed",
    call: "Call us",
    directions: "Directions",
    map: "Map",
    address: "Address",
    phone: "Phone",
    email: "Email",
    instagram: "Instagram",
    follow: "Follow us",
    mapTitle: "Doni’s Trattoria at Hornsbergs Strand",
    footerLine: "Italian flavours by Hornsbergs Strand.",
  },
} as const;

const days = {
  sv: ["Måndag", "Tisdag", "Onsdag", "Torsdag", "Fredag", "Lördag", "Söndag"],
  en: [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
  ],
};

function Reveal({
  children,
  className = "",
  delay = 0,
}: {
  children: ReactNode;
  className?: string;
  delay?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (
      !node ||
      !("IntersectionObserver" in window) ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      node.getBoundingClientRect().top < window.innerHeight
    ) {
      return;
    }

    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      node.animate([{ opacity: 0.75 }, { opacity: 1 }], {
        duration: 220,
        delay: Math.min(delay, 80),
        fill: "backwards",
      });
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [delay]);

  return <div ref={ref} className={className}>{children}</div>;
}

function normalizeDishName(value: string) {
  return value.trim().toLocaleLowerCase("sv-SE");
}

function getDishName(dish: Dish, lang: Lang) {
  if (lang === "en") {
    return (
      dish.nameEn?.trim() ||
      ENGLISH_DISH_NAMES[normalizeDishName(dish.name)] ||
      dish.name
    );
  }
  return dish.name;
}

function DishTitle({ name }: { name: string }) {
  const prefix = name.match(/^([\p{Lu} ]+) – (.+)$/u);
  return (
    <h3 className="font-serif text-[23px] leading-tight text-[#f6ead4]">
      {prefix ? (
        <>
          <span className="mb-1.5 block font-sans text-xs font-bold tracking-[0.16em] text-[#e2b864]">
            {prefix[1]}<span className="sr-only"> – </span>
          </span>
          {prefix[2]}
        </>
      ) : name}
    </h3>
  );
}

function DishDescription({ text }: { text: string }) {
  // Keep the published wording, including any unstructured descriptions.
  const parts = text.match(/^(.+?) +(Ingredienser:|Ingredients:) +(.+)$/i);
  if (!parts) {
    return <p className="mt-3 whitespace-pre-line text-base leading-6 text-white/80">{text}</p>;
  }
  return (
    <>
      <p className="mb-4 mt-3 text-base leading-6 text-white/85">{parts[1]}</p>
      <p className="mt-auto border-t border-white/10 pt-3 text-[15px] leading-6 text-white/75">
        <strong className="font-semibold text-[#f4ead8]">{parts[2]}</strong> {parts[3]}
      </p>
    </>
  );
}

function SectionEyebrow({ children }: { children: ReactNode }) {
  return (
    <p className="text-[10px] font-black uppercase tracking-[0.34em] text-[#d6aa58] sm:text-[11px]">
      {children}
    </p>
  );
}

export function DonisTrattoriaLuxuryExperience({
  site,
  images = {},
  initialLang = "sv",
}: {
  site: RestaurantSite | null;
  images?: Record<string, string>;
  initialLang?: Lang;
}) {
  const [lang, setLang] = useState<Lang>(initialLang);
  const mobileMenu = useRef<HTMLDialogElement>(null);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(
    null,
  );
  const [galleryFilter, setGalleryFilter] = useState<string>("all");

  useEffect(() => {
    const previous = document.documentElement.lang;
    document.documentElement.lang = lang;
    return () => {
      document.documentElement.lang = previous;
    };
  }, [lang]);

  useEffect(() => {
    const dialog = mobileMenu.current;
    if (!dialog) return;

    const previous = document.body.style.overflow;
    const desktopQuery = window.matchMedia("(min-width: 1024px)");
    const unlockOnDesktop = (event: MediaQueryListEvent) => {
      if (event.matches) dialog.close();
    };

    const restoreScroll = () => {
      document.body.style.overflow = previous;
    };
    dialog.addEventListener("close", restoreScroll);
    desktopQuery.addEventListener("change", unlockOnDesktop);

    return () => {
      dialog.removeEventListener("close", restoreScroll);
      restoreScroll();
      desktopQuery.removeEventListener("change", unlockOnDesktop);
    };
  }, []);

  const t = copy[lang];
  const isFallback = site === null;
  const displaySite = site ?? DONIS_LUXURY_FALLBACK_SITE;
  const displayImages = isFallback ? DONIS_LUXURY_FALLBACK_IMAGES : images;
  const text = displaySite.text;
  const business = displaySite.business;
  const brandName = business.name || "Doni’s Trattoria";
  const normalizedBrandName = brandName
    .trim()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ")
    .toLowerCase();
  const showDonisLogo = normalizedBrandName === "doni's trattoria";
  const brandPrimary = brandName.replace(/\s+Trattoria$/i, "");
  const brandSecondary = /\bTrattoria$/i.test(brandName) ? "Trattoria" : "";
  const fullAddress = [business.address, business.postalCode, business.city]
    .filter(Boolean)
    .join(", ");
  const hasLocation = Boolean(fullAddress || business.mapUrl);
  const mapsUrl =
    business.mapUrl ||
    (fullAddress
      ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
          [business.name, fullAddress].filter(Boolean).join(" "),
        )}`
      : "");
  const mapEmbedUrl = fullAddress
    ? `https://www.google.com/maps?q=${encodeURIComponent(fullAddress)}&output=embed`
    : "";
  const phoneHref = business.phone
    ? `tel:${business.phone.replace(/[^+\d]/g, "")}`
    : "";
  const emailHref = business.email ? `mailto:${business.email}` : "";
  const instagramUrl =
    business.instagramUrl ||
    (business.instagram
      ? `https://www.instagram.com/${business.instagram.replace(/^@/, "")}/`
      : "");

  const locationLabel =
    [business.address, business.city].filter(Boolean).join(" · ") ||
    (lang === "sv" ? "Välkommen" : "Welcome");
  const locationFeature =
    business.address || business.city
      ? lang === "sv"
        ? `På ${business.address || business.city}`
        : `At ${business.address || business.city}`
      : lang === "sv"
        ? "Välkommen"
        : "Welcome";
  const mapTitle = fullAddress ? `${brandName} – ${fullAddress}` : brandName;
  const footerLine = business.city
    ? lang === "sv"
      ? `Italienska smaker i ${business.city}.`
      : `Italian flavours in ${business.city}.`
    : lang === "sv"
      ? "Italienska smaker."
      : "Italian flavours.";

  const visibleDishes = [...displaySite.dishes]
    .filter((dish) => !dish.hidden && !dish.archived)
    .sort((a, b) => a.sortOrder - b.sortOrder);

  const dishesByCategory = (categoryId: string) =>
    visibleDishes
      .filter((dish) => dish.categoryId === categoryId)
      .sort((a, b) => a.sortOrder - b.sortOrder);

  const categories = [...displaySite.categories]
    .filter(
      (category) =>
        !category.hidden && dishesByCategory(category.id).length > 0,
    )
    .sort((a, b) => a.sortOrder - b.sortOrder);

  const rotatingDishes =
    site && site.showRotatingMenu !== false &&
    categories.some((category) => category.id === EUROPE_CATEGORY_ID)
      ? dishesByCategory(EUROPE_CATEGORY_ID)
      : [];

  const menuDish = (dish: Dish) => ({
    id: dish.id,
    name: getDishName(dish, lang),
    description: dish.description[lang],
    photo: dish.image ? displayImages[dish.image.id] || null : null,
  });

  const carouselDish = (dish: Dish) => {
    const card = menuDish(dish);
    const custom = dish.carouselImage && displayImages[dish.carouselImage.id];
    return { ...card, photo: custom || defaultPlatePhotos[dish.id] || card.photo };
  };

  const activeCategoryId =
    selectedCategoryId &&
    categories.some((category) => category.id === selectedCategoryId)
      ? selectedCategoryId
      : categories[0]?.id ?? null;

  const activeDishes = activeCategoryId
    ? dishesByCategory(activeCategoryId)
    : [];

  const hero =
    displaySite.media.hero && displayImages[displaySite.media.hero.id]
      ? displayImages[displaySite.media.hero.id]
      : isFallback
        ? heroFallback
        : null;

  const booking = displaySite.links.booking;
  const bookingHref = booking || phoneHref;
  const order = displaySite.links.order;

  const featured = [...visibleDishes]
    .filter((dish) => dish.image && Boolean(displayImages[dish.image.id]))
    .sort((a, b) => {
      const aIndex = FEATURED_PRIORITY.indexOf(normalizeDishName(a.name));
      const bIndex = FEATURED_PRIORITY.indexOf(normalizeDishName(b.name));
      const aRank = aIndex === -1 ? FEATURED_PRIORITY.length + a.sortOrder : aIndex;
      const bRank = bIndex === -1 ? FEATURED_PRIORITY.length + b.sortOrder : bIndex;
      return aRank - bRank;
    })
    .slice(0, 4);

  const rawGallery = [...displaySite.media.gallery]
    .filter((item) => Boolean(displayImages[item.id]))
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((item) => ({
      id: item.id,
      url: displayImages[item.id],
      alt: item.alt[lang],
      kind: item.kind as GalleryKind,
    }));

  const dishGallery = visibleDishes
    .filter(
      (dish) =>
        dish.image &&
        Boolean(displayImages[dish.image.id]) &&
        !rawGallery.some((item) => item.id === dish.image?.id),
    )
    .map((dish) => ({
      id: dish.image!.id,
      url: displayImages[dish.image!.id],
      alt: dish.image!.alt[lang],
      kind: "food" as GalleryKind,
    }));

  const galleryVisuals =
    rawGallery.length >= 9
      ? rawGallery
      : [...rawGallery, ...dishGallery].slice(0, 9);

  const galleryKinds = Array.from(
    new Set(galleryVisuals.map((item) => item.kind)),
  );

  const filteredGallery =
    galleryFilter === "all"
      ? galleryVisuals
      : galleryVisuals.filter((item) => item.kind === galleryFilter);

  const fallbackAboutMedia = DONIS_LUXURY_FALLBACK_SITE.media.family;
  const fallbackContactMedia = DONIS_LUXURY_FALLBACK_SITE.media.gallery.find(
    (item) => item.kind === "exterior",
  );

  const contactImage =
    rawGallery.find((item) => item.kind === "exterior") ??
    (isFallback &&
    fallbackContactMedia &&
    DONIS_LUXURY_FALLBACK_IMAGES[fallbackContactMedia.id]
      ? {
          id: fallbackContactMedia.id,
          url: DONIS_LUXURY_FALLBACK_IMAGES[fallbackContactMedia.id],
          alt: fallbackContactMedia.alt[lang],
          kind: "exterior" as GalleryKind,
        }
      : null);

  const aboutImage =
    displaySite.media.family && displayImages[displaySite.media.family.id]
      ? {
          url: displayImages[displaySite.media.family.id],
          alt: displaySite.media.family.alt[lang],
        }
      : displaySite.media.owner && displayImages[displaySite.media.owner.id]
        ? {
            url: displayImages[displaySite.media.owner.id],
            alt: displaySite.media.owner.alt[lang],
          }
        : rawGallery.find(
              (item) =>
                item.kind === "interior" ||
                item.kind === "exterior" ||
                item.kind === "atmosphere",
            ) ??
          (isFallback &&
          fallbackAboutMedia &&
          DONIS_LUXURY_FALLBACK_IMAGES[fallbackAboutMedia.id]
            ? {
                url: DONIS_LUXURY_FALLBACK_IMAGES[fallbackAboutMedia.id],
                alt: fallbackAboutMedia.alt[lang],
              }
            : rawGallery[0] ?? (hero ? { url: hero, alt: brandName } : null));

  const galleryKindLabel = (kind: string) => {
    if (kind === "food") return t.kindFood;
    if (kind === "interior") return t.kindInterior;
    if (kind === "exterior") return t.kindExterior;
    if (kind === "atmosphere") return t.kindAtmosphere;
    if (kind === "family") return t.kindFamily;
    return kind;
  };

  const formatPrice = (dish: Dish) => {
    if (dish.priceOre === null) return null;
    return (
      (dish.priceOre / 100).toLocaleString(
        lang === "sv" ? "sv-SE" : "en-SE",
        { maximumFractionDigits: 2 },
      ) + " kr"
    );
  };

  const values = [
    { icon: UtensilsCrossed, label: t.featureTaste },
    { icon: Heart, label: t.featureFamily },
    { icon: Waves, label: locationFeature },
    { icon: Wine, label: t.featureWine },
    { icon: UsersRound, label: t.featureWelcome },
  ];

  const closeMobileMenu = () => mobileMenu.current?.close();

  return (
    <div
      lang={lang}
      className="min-h-screen overflow-x-hidden bg-[#080a08] text-[#f4ead8] selection:bg-[#d6aa58] selection:text-[#0c0d0b] [overflow-wrap:anywhere] [&_a:focus-visible]:outline-2 [&_button:focus-visible]:outline-2 [&_summary:focus-visible]:outline-2 [&_:focus-visible]:outline-offset-4 [&_:focus-visible]:outline-[#ffda88] [&_button]:cursor-pointer motion-reduce:[&_*]:transition-none"
    >
      <section id="top" className="relative overflow-hidden bg-[#080a08]">
        {hero && (
          <img
            src={hero}
            alt={displaySite.media.hero?.alt[lang] || brandName}
            className="absolute right-0 top-0 h-[78%] w-full object-cover object-[30%_center] sm:h-full sm:w-[78%] sm:object-center"
            fetchPriority="high"
          />
        )}
        <div className="absolute inset-0 bg-[linear-gradient(90deg,#080a08_0%,rgba(8,10,8,.68)_38%,transparent_95%)] sm:bg-[linear-gradient(90deg,#080a08_22%,rgba(8,10,8,.84)_36%,rgba(8,10,8,.12)_68%,rgba(8,10,8,.20)_100%)]" />
        <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(8,10,8,.6),transparent_19%,rgba(8,10,8,.75)_47%,#080a08_76%)] sm:bg-[linear-gradient(180deg,rgba(8,10,8,.68),transparent_30%,rgba(8,10,8,.12)_65%,rgba(8,10,8,.86))]" />

        <header className="relative z-30 border-b border-white/10 bg-black/45 backdrop-blur-md">
          <div className="mx-auto flex min-h-[68px] max-w-[1460px] items-center justify-between gap-2 sm:min-h-[76px] px-4 sm:px-8 lg:px-12">
            <a
              href="#top"
              aria-label={brandName}
              className="group flex min-w-0 items-center gap-2 sm:gap-3"
            >
              {showDonisLogo && (
                <span
                  aria-hidden="true"
                  className="h-10 w-12 shrink-0 rounded-[12px] max-[359px]:hidden sm:h-12 sm:w-14 border border-[#d6aa58]/40 bg-[#ead7ae] bg-center bg-no-repeat transition group-hover:border-[#d6aa58]"
                  style={{
                    backgroundImage: "url('/donis-logo.png')",
                    backgroundSize: "82% auto",
                  }}
                />
              )}
              <span>
                <span className="block font-serif text-[25px] font-semibold leading-[0.9] tracking-[-0.04em] text-[#f6ead4]">
                  {brandPrimary}
                </span>
                <span className="mt-1 block text-[8px] font-black uppercase tracking-[0.34em] text-[#d6aa58]">
                  {brandSecondary}
                </span>
              </span>
            </a>

            <nav
              aria-label={lang === "sv" ? "Huvudmeny" : "Main menu"}
              className="hidden items-center gap-6 text-sm font-semibold text-white/90 lg:flex xl:gap-8"
            >
              <a className="transition hover:text-[#e1b967]" href="#om">
                {t.about}
              </a>
              <a className="transition hover:text-[#e1b967]" href="#meny">
                {t.menu}
              </a>
              {galleryVisuals.length > 0 && (
                <a className="transition hover:text-[#e1b967]" href="#galleri">
                  {t.gallery}
                </a>
              )}
              <a className="transition hover:text-[#e1b967]" href="#kontakt">
                {t.contact}
              </a>
            </nav>

            <div className="ml-auto flex items-center gap-2 lg:ml-0">
              <div
                role="group"
              className="flex items-center lg:mr-2 lg:border-r lg:border-white/20 lg:pr-3"
                aria-label={t.language}
              >
                {(["sv", "en"] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => setLang(option)}
                    aria-pressed={lang === option}
                    className={
                      "min-h-11 min-w-11 rounded-full text-sm! font-bold! uppercase transition " +
                      (lang === option
                        ? "bg-[#d6aa58]/15 text-[#f5cb77]"
                        : "text-white/80 hover:text-white")
                    }
                  >
                    {option}
                  </button>
                ))}
              </div>
              {bookingHref && (
                <a
                  href={bookingHref}
                  target={booking ? "_blank" : undefined}
                  rel={booking ? "noopener noreferrer" : undefined}
                  className="hidden min-h-11 items-center gap-2 rounded-full border border-[#d6aa58]/70 px-4 text-sm lg:inline-flex font-bold text-[#f4ead8] transition hover:bg-[#d6aa58] hover:text-[#11120f]!"
                >
                  <CalendarDays className="h-4 w-4" />
                  {t.book}
                </a>
              )}
              {order && (
                <a
                  href={order}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hidden min-h-11 items-center gap-2 rounded-full bg-[#deb45f] px-4 text-sm lg:inline-flex font-black text-[#15140f]! shadow-[0_10px_30px_rgba(214,170,88,.18)] transition hover:-translate-y-0.5 hover:bg-[#ebc66f]"
                >
                  <ShoppingBag className="h-4 w-4" />
                  {t.order}
                </a>
              )}
            </div>

            <button
              type="button"
              aria-haspopup="dialog"
              onClick={() => {
                mobileMenu.current?.showModal();
                document.body.style.overflow = "hidden";
              }}
              aria-label={t.openMenu}
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-white/15 bg-black/30 text-white lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
          </div>
        </header>

        <dialog
          ref={mobileMenu}
          aria-label={lang === "sv" ? "Huvudmeny" : "Main menu"}
          className="fixed inset-0 h-dvh max-h-none w-full max-w-none overflow-y-auto bg-[#080a08] px-5 py-5 text-[#f4ead8] backdrop:bg-black/80"
        >
          <div className="mx-auto flex max-w-md items-center justify-between">
            <a
              href="#top"
              onClick={closeMobileMenu}
              className="font-serif text-3xl text-[#f4ead8]"
            >
              {brandPrimary}
            </a>
            <button
              type="button"
              onClick={closeMobileMenu}
              aria-label={t.closeMenu}
              className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-white/15"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
          <nav className="mx-auto mt-6 grid max-w-md gap-2 font-serif text-3xl">
            <a onClick={closeMobileMenu} className="border-b border-white/10 py-4" href="#om">
              {t.about}
            </a>
            <a onClick={closeMobileMenu} className="border-b border-white/10 py-4" href="#meny">
              {t.menu}
            </a>
            {galleryVisuals.length > 0 && (
              <a
                onClick={closeMobileMenu}
                className="border-b border-white/10 py-4"
                href="#galleri"
              >
                {t.gallery}
              </a>
            )}
            <a onClick={closeMobileMenu} className="border-b border-white/10 py-4" href="#kontakt">
              {t.contact}
            </a>
          </nav>
          <div className="mx-auto mt-8 flex max-w-md items-center gap-2">
            {(["sv", "en"] as const).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setLang(option)}
                aria-pressed={lang === option}
                className={
                  "min-h-11 rounded-full border px-5 py-2 text-sm! font-bold! uppercase " +
                  (lang === option
                    ? "border-[#d6aa58] bg-[#d6aa58] text-black"
                    : "border-white/15 text-white/60")
                }
              >
                {option}
              </button>
            ))}
          </div>
          <div className="mx-auto mt-8 grid max-w-md gap-3">
            {bookingHref && (
              <a
                href={bookingHref}
                target={booking ? "_blank" : undefined}
                rel={booking ? "noopener noreferrer" : undefined}
                className="inline-flex min-h-[52px] items-center justify-center gap-2 rounded-full border border-[#d6aa58]/70 px-6 font-bold"
              >
                <CalendarDays className="h-4 w-4" />
                {t.book}
              </a>
            )}
            {order && (
              <a
                href={order}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[52px] items-center justify-center gap-2 rounded-full bg-[#deb45f] px-6 font-black text-[#15140f]!"
              >
                <ShoppingBag className="h-4 w-4" />
                {t.order}
              </a>
            )}
          </div>
        </dialog>

        <div className="relative z-10 mx-auto flex min-h-[490px] max-w-[1460px] items-center px-4 pb-8 pt-16 sm:min-h-[540px] sm:px-8 sm:py-14 lg:min-h-[586px] lg:px-12">
          <div className="w-full max-w-[760px]">
            <Reveal>
              <SectionEyebrow>{t.eyebrow}</SectionEyebrow>
              <h1 className="mt-4 max-w-[10ch] text-balance font-serif text-[clamp(3.75rem,17vw,4.8rem)] leading-[0.94] tracking-[-0.048em] sm:text-[clamp(5rem,8vw,7.6rem)] text-[#f6ead4]">
                {text.heroTitle[lang] || brandName}
              </h1>
              {text.heroDescription[lang] && (
                <p className="mt-5 max-w-[540px] text-base leading-6 text-white/95 [text-shadow:0_1px_5px_#080a08] sm:max-w-[52vw] sm:text-lg sm:leading-7 lg:max-w-[540px]">
                  {text.heroDescription[lang]}
                </p>
              )}
              <div className="mt-7 grid grid-cols-2 gap-3 sm:flex sm:flex-wrap [&>a:only-child]:col-span-full">
                {bookingHref && (
                  <a
                    href={bookingHref}
                    target={booking ? "_blank" : undefined}
                    rel={booking ? "noopener noreferrer" : undefined}
                    className="col-span-full inline-flex min-h-[50px] items-center justify-center gap-2 rounded-full bg-[#deb45f] px-6 text-base font-black text-[#15140f]! shadow-[0_8px_24px_rgba(214,170,88,.16)] transition hover:bg-[#ebc66f]"
                  >
                    <CalendarDays className="h-[18px] w-[18px]" />
                    {t.book}
                  </a>
                )}
                <a
                  href="#meny"
                  className="inline-flex min-h-12 items-center justify-center gap-2 rounded-full border border-[#d6aa58]/80 bg-black/55 px-2 text-sm font-bold text-[#f7ecd7] transition hover:border-[#e7bd67] hover:text-[#e7bd67] sm:px-6 sm:text-base"
                >
                  {t.viewMenu}
                  <ArrowRight className="h-4 w-4" />
                </a>
                {order && (
                  <a
                    href={order}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-12 items-center justify-center gap-2 rounded-full border border-white/40 bg-black/55 px-2 text-sm font-bold text-[#f7ecd7] transition hover:border-[#e7bd67] hover:text-[#e7bd67] sm:px-6 sm:text-base"
                  >
                    <ShoppingBag className="h-4 w-4" />
                    {t.order}
                  </a>
                )}
              </div>
            </Reveal>
          </div>
        </div>

        <div className="relative z-20 border-y border-white/10 bg-[#080a08]/95">
          <div className="mx-auto grid max-w-[1460px] grid-cols-2 gap-x-3 px-4 py-2 sm:px-8 md:grid-cols-5 md:py-0 lg:px-12">
            {values.map((item, index) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.label}
                  className={
                    "flex min-h-10 items-center gap-2 border-white/10 py-2 last:col-span-2 last:justify-center md:min-h-[72px] md:last:col-span-1 md:last:justify-start lg:gap-3 " +
                    (index > 0 ? "md:border-l md:pl-3 lg:pl-5" : "")
                  }
                >
                  <Icon className="h-[18px] w-[18px] shrink-0 text-[#d6aa58]" strokeWidth={1.7} />
                  <span className="text-xs font-semibold text-white/85 lg:text-sm">
                    {item.label}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {rotatingDishes.length > 1 && (
        <div className="px-4 sm:px-8 lg:px-12">
          <DishCarousel lang={lang} dishes={rotatingDishes.map(carouselDish)} />
        </div>
      )}

      {featured.length > 0 && (
        <section className="relative border-b border-white/10 bg-[#0a0c0a] px-4 py-12 sm:px-8 lg:px-12">
          <div className="mx-auto max-w-[1460px]">
            <Reveal>
              <div className="mb-7 flex items-end justify-between gap-4">
                <div>
                  <SectionEyebrow>{t.featuredKicker}</SectionEyebrow>
                  <h2 className="mt-2 font-serif text-3xl tracking-[-0.035em] text-[#f4ead8] sm:text-4xl">
                    {t.featuredTitle}
                  </h2>
                </div>
                <a
                  href="#meny"
                  className="hidden items-center gap-2 text-xs font-bold text-[#d6aa58] transition hover:text-[#efcd87] sm:inline-flex"
                >
                  {t.viewMenu}
                  <ArrowRight className="h-4 w-4" />
                </a>
              </div>
            </Reveal>
            <div className="grid grid-flow-col auto-cols-[84%] snap-x gap-4 overflow-x-auto p-1.5 sm:grid-flow-row sm:grid-cols-2 sm:overflow-visible xl:grid-cols-4">
              {featured.map((dish, index) => {
                const price = formatPrice(dish);
                const category = categories.find(
                  (item) => item.id === dish.categoryId,
                );
                return (
                  <Reveal key={dish.id} className="snap-center" delay={index * 45}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedCategoryId(dish.categoryId);
                        const menu = document.getElementById("meny");
                        menu?.focus({ preventScroll: true });
                        menu?.scrollIntoView({
                          behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
                            ? "instant"
                            : "smooth",
                        });
                      }}
                      className="group flex h-full w-full flex-col overflow-hidden rounded-[18px] border border-white/12 bg-[#111410] text-left shadow-[0_18px_55px_rgba(0,0,0,.22)] transition duration-300 motion-safe:hover:-translate-y-0.5 hover:border-[#d6aa58]/45"
                    >
                      <div className="relative aspect-[3/2] w-full overflow-hidden bg-[#171a15]">
                        <img
                          src={displayImages[dish.image!.id]}
                          alt={dish.image!.alt[lang]}
                          className="h-full w-full object-cover transition duration-300 motion-safe:group-hover:scale-[1.02]"
                          loading="lazy"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/35 via-transparent to-transparent" />
                      </div>
                      <div className="w-full p-4">
                        <div className="flex items-start justify-between gap-4">
                          <DishTitle name={getDishName(dish, lang)} />
                          {price && (
                            <span className="shrink-0 text-sm font-black text-[#deb45f]">
                              {price}
                            </span>
                          )}
                        </div>
                        {dish.description[lang] ? (
                          <p className="mt-2 line-clamp-2 text-[15px] leading-6 text-white/75">
                            {dish.description[lang]}
                          </p>
                        ) : category ? (
                          <p className="mt-2 text-[10px] font-bold uppercase tracking-[0.2em] text-white/70">
                            {category.name[lang] || category.name.sv}
                          </p>
                        ) : null}
                      </div>
                    </button>
                  </Reveal>
                );
              })}
            </div>
          </div>
        </section>
      )}

      <section
        id="om"
        className="scroll-mt-20 border-b border-white/10 bg-[#090b09] px-4 py-12 sm:px-8 sm:py-16 lg:px-12 lg:py-20"
      >
        <div
          className={
            "mx-auto grid max-w-[1460px] overflow-hidden rounded-[28px] border border-white/10 bg-[#0e110e] " +
            (aboutImage ? "lg:grid-cols-[1.02fr_.98fr]" : "")
          }
        >
          {aboutImage && (
            <Reveal className="min-h-[260px] sm:min-h-[420px] lg:min-h-[560px]">
              <div className="relative h-full min-h-[260px] overflow-hidden sm:min-h-[420px] lg:min-h-[560px]">
                <img
                  src={aboutImage.url}
                  alt={aboutImage.alt}
                  loading="lazy"
                  className="absolute inset-0 h-full w-full object-cover"
                />
                <div className="absolute inset-0 bg-[linear-gradient(180deg,transparent_45%,rgba(5,6,5,.72)_100%)]" />
                <div className="absolute bottom-5 left-4 max-w-[90%] rounded-full border border-[#d6aa58]/45 bg-black/45 px-4 py-2 text-[10px] font-black uppercase tracking-[0.22em] text-[#e9c779] backdrop-blur">
                  {locationLabel}
                </div>
              </div>
            </Reveal>
          )}

          <Reveal delay={90} className="flex">
            <div className="relative flex w-full flex-col justify-center overflow-hidden px-5 py-8 sm:px-10 lg:px-14 lg:py-16">
              <div className="absolute -right-28 top-8 h-64 w-64 rounded-full border border-[#d6aa58]/10" />
              <div className="absolute -right-16 top-24 h-40 w-40 rounded-full border border-[#d6aa58]/10" />
              <SectionEyebrow>{t.aboutKicker}</SectionEyebrow>
              <h2 className="mt-4 max-w-[560px] font-serif text-balance text-[2.4rem] leading-[1.05] tracking-[-0.035em] text-[#f4ead8] sm:text-6xl">
                {text.aboutTitle[lang] || brandName}
              </h2>
              <div className="mt-7 max-w-[620px] space-y-4 text-base leading-7 text-white/80">
                {text.story[lang] && <p>{text.story[lang]}</p>}
                {text.ownerIntroduction[lang] && (
                  <p>{text.ownerIntroduction[lang]}</p>
                )}
                {text.philosophy[lang] && <p>{text.philosophy[lang]}</p>}
              </div>
              <a
                href={galleryVisuals.length > 0 ? "#galleri" : "#meny"}
                className="mt-8 inline-flex w-fit min-h-12 items-center gap-2 rounded-full bg-[#deb45f] px-6 text-sm font-black text-[#15140f]! transition hover:-translate-y-0.5 hover:bg-[#ebc66f]"
              >
                {t.aboutCta}
                <ArrowRight className="h-4 w-4" />
              </a>
            </div>
          </Reveal>
        </div>
      </section>

      <section
        id="meny"
        tabIndex={-1}
        aria-label={t.menu}
        className="scroll-mt-20 border-b border-white/10 bg-[#080a08] px-4 py-12 sm:px-8 sm:py-16 lg:px-12 lg:py-20"
      >
        <div className="mx-auto max-w-[1460px]">
          <Reveal>
            <div className="mx-auto max-w-3xl text-center">
              <SectionEyebrow>{t.menuKicker}</SectionEyebrow>
              {text.menuTitle[lang] && (
                <h2 className="mt-4 font-serif text-balance text-[2.4rem] leading-[1.05] tracking-[-0.035em] text-[#f4ead8] sm:text-5xl lg:text-6xl">
                  {text.menuTitle[lang]}
                </h2>
              )}
              {text.menuIntro[lang] && (
                <p className="mx-auto mt-4 max-w-2xl text-base leading-7 text-white/80">
                  {text.menuIntro[lang]}
                </p>
              )}
              {isFallback && (
                <p className="mx-auto mt-3 max-w-2xl text-xs leading-5 text-white/70">
                  {t.menuFallbackNote}
                </p>
              )}
            </div>
          </Reveal>

          {categories.length > 0 ? (
            <>
              <div className="mx-auto mt-6 flex flex-wrap justify-center gap-2">
                {categories.map((category) => {
                  const active = category.id === activeCategoryId;
                  if (categories.length === 1) {
                    return (
                      <span key={category.id} className="rounded-full border border-[#deb45f]/50 px-5 py-2 text-sm font-bold text-[#e7bd67]">
                        {category.name[lang] || category.name.sv}
                      </span>
                    );
                  }
                  return (
                    <button
                      key={category.id}
                      type="button"
                      onClick={() => setSelectedCategoryId(category.id)}
                      aria-pressed={active}
                      className={
                        "min-h-11 rounded-full border px-4 text-sm! font-semibold! transition " +
                        (active
                          ? "border-[#deb45f] bg-[#deb45f] text-[#15140f]!"
                          : "border-white/18 bg-white/[0.02] text-white/68 hover:border-[#d6aa58]/55 hover:text-[#e7bd67]")
                      }
                    >
                      {category.name[lang] || category.name.sv}
                    </button>
                  );
                })}
              </div>

              <div className="mt-7 flex flex-wrap justify-center gap-5">
                {activeDishes.map((dish) => {
                  const { name, description, photo: dishImage } = menuDish(dish);
                  const price = formatPrice(dish);
                  return (
                    <Reveal
                      key={dish.id}
                      className="w-full sm:w-[calc(50%-0.625rem)] lg:w-[calc((100%-2.5rem)/3)] xl:w-[calc((100%-3.75rem)/4)]"
                    >
                      <article className="group flex h-full flex-col overflow-hidden rounded-[20px] border border-white/12 bg-[#10130f] shadow-[0_18px_55px_rgba(0,0,0,.20)] transition duration-300 motion-safe:hover:-translate-y-0.5 hover:border-[#d6aa58]/45">
                        {dishImage ? (
                          <div className="aspect-[3/2] shrink-0 overflow-hidden bg-[#171a15]">
                            <img
                              src={dishImage}
                              alt={dish.image!.alt[lang]}
                              loading="lazy"
                              className="h-full w-full object-cover transition duration-300 motion-safe:group-hover:scale-[1.02]"
                            />
                          </div>
                        ) : (
                          <div className="flex aspect-[3/2] shrink-0 items-center justify-center bg-[radial-gradient(circle_at_center,rgba(214,170,88,.12),transparent_58%)]">
                            <UtensilsCrossed className="h-8 w-8 text-[#d6aa58]/45" strokeWidth={1.3} />
                          </div>
                        )}
                        <div className="flex flex-1 flex-col p-5">
                          <div className="flex items-start justify-between gap-4">
                            <DishTitle name={name} />
                            {price && (
                              <span className="shrink-0 text-sm font-black text-[#deb45f]">
                                {price}
                              </span>
                            )}
                          </div>
                          {description && (
                            <DishDescription text={description} />
                          )}
                        </div>
                      </article>
                    </Reveal>
                  );
                })}
              </div>
            </>
          ) : (
            <p className="mt-12 text-center text-white/55">{t.noMenu}</p>
          )}
        </div>
      </section>

      {galleryVisuals.length > 0 && (
        <section
          id="galleri"
          className="scroll-mt-20 border-b border-white/10 bg-[#0a0c0a] px-4 py-12 sm:px-8 sm:py-16 lg:px-12 lg:py-20"
        >
          <div className="mx-auto max-w-[1460px]">
            <Reveal>
              <div className="mx-auto max-w-3xl text-center">
                <SectionEyebrow>{t.galleryKicker}</SectionEyebrow>
                {text.galleryTitle[lang] && (
                  <h2 className="mt-4 font-serif text-balance text-[2.4rem] leading-[1.05] tracking-[-0.035em] text-[#f4ead8] sm:text-6xl">
                    {text.galleryTitle[lang]}
                  </h2>
                )}
                {text.galleryIntro[lang] && (
                  <p className="mx-auto mt-4 max-w-2xl text-base leading-7 text-white/80">
                    {text.galleryIntro[lang]}
                  </p>
                )}
              </div>
            </Reveal>

            {galleryKinds.length > 1 && (
              <div className="mt-6 flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setGalleryFilter("all")}
                  aria-pressed={galleryFilter === "all"}
                  className={
                    "min-h-11 rounded-full border px-4 text-sm! font-semibold! transition " +
                    (galleryFilter === "all"
                      ? "border-[#deb45f] bg-[#deb45f] text-[#15140f]!"
                      : "border-white/18 text-white/80 hover:border-[#d6aa58]/55 hover:text-[#e7bd67]")
                  }
                >
                  {t.all}
                </button>
                {galleryKinds.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => setGalleryFilter(kind)}
                    aria-pressed={galleryFilter === kind}
                    className={
                      "min-h-11 rounded-full border px-4 text-sm! font-semibold! transition " +
                      (galleryFilter === kind
                        ? "border-[#deb45f] bg-[#deb45f] text-[#15140f]!"
                        : "border-white/18 text-white/80 hover:border-[#d6aa58]/55 hover:text-[#e7bd67]")
                    }
                  >
                    {galleryKindLabel(kind)}
                  </button>
                ))}
              </div>
            )}

            <div className="mt-7 grid auto-rows-[40vw] grid-cols-2 gap-3 sm:auto-rows-[28vw] lg:auto-rows-[clamp(185px,17vw,255px)] lg:grid-cols-12">
              {filteredGallery.map((item, index) => {
                const count = filteredGallery.length;
                // With an odd number of photos, the first tile fills two rows.
                const lead = index === 0 && count % 2 === 1;
                const pair = count % 4 >= 2 && index >= count - 2;
                const spanClass = lead
                  ? "col-span-2 row-span-2 lg:col-span-6 lg:only:col-start-4"
                  : pair
                    ? "lg:col-span-6"
                    : "lg:col-span-3";
                return (
                  <Reveal
                    key={item.id}
                    className={
                      "group relative overflow-hidden rounded-[18px] border border-white/8 bg-[#111410] " +
                      spanClass
                    }
                    delay={index * 45}
                  >
                    <img
                      src={item.url}
                      alt={item.alt}
                      loading="lazy"
                      className="h-full w-full object-cover transition duration-300 motion-safe:group-hover:scale-[1.02]"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/30 via-transparent to-transparent opacity-70" />
                  </Reveal>
                );
              })}
            </div>
          </div>
        </section>
      )}

      <section
        id="kontakt"
        className="scroll-mt-20 bg-[#080a08] px-4 py-12 sm:px-8 sm:py-16 lg:px-12 lg:py-20"
      >
        <div className="mx-auto max-w-[1460px]">
          <Reveal>
            <div className="mb-7 max-w-3xl">
              <SectionEyebrow>{t.contactKicker}</SectionEyebrow>
              {text.contactTitle[lang] && (
                <h2 className="mt-4 font-serif text-balance text-[2.4rem] leading-[1.05] tracking-[-0.035em] text-[#f4ead8] sm:text-6xl">
                  {text.contactTitle[lang]}
                </h2>
              )}
              {text.contactBody[lang] && (
                <p className="mt-5 max-w-2xl text-base leading-7 text-white/80">
                  {text.contactBody[lang]}
                </p>
              )}
            </div>
          </Reveal>

          <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-[1fr_0.85fr_1.25fr]">
            <Reveal>
              <div className="h-full rounded-[24px] border border-white/10 bg-[#10130f] p-5 sm:p-6">
                <div className="grid gap-5">
                  {fullAddress && (
                    <a
                      href={mapsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="group flex items-start gap-4"
                    >
                      <span className="mt-0.5 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[#d6aa58]/30 bg-[#d6aa58]/8 text-[#e7bd67]">
                        <MapPin className="h-4 w-4" />
                      </span>
                      <span>
                        <span className="block text-xs font-bold uppercase tracking-[0.14em] text-[#dfb967]">
                          {t.address}
                        </span>
                        <span className="mt-1 block text-base leading-6 text-white/90 transition group-hover:text-[#e7bd67]">
                          {business.address}
                          {(business.postalCode || business.city) && <br />}
                          {[business.postalCode, business.city].filter(Boolean).join(" ")}
                        </span>
                      </span>
                    </a>
                  )}
                  {business.phone && (
                    <a href={phoneHref} className="group flex items-center gap-4">
                      <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[#d6aa58]/30 bg-[#d6aa58]/8 text-[#e7bd67]">
                        <Phone className="h-4 w-4" />
                      </span>
                      <span>
                        <span className="block text-xs font-bold uppercase tracking-[0.14em] text-[#dfb967]">
                          {t.phone}
                        </span>
                        <span className="mt-1 block text-base text-white/90 transition group-hover:text-[#e7bd67]">
                          {business.phone}
                        </span>
                      </span>
                    </a>
                  )}
                  {business.email && (
                    <a href={emailHref} className="group flex items-center gap-4">
                      <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[#d6aa58]/30 bg-[#d6aa58]/8 text-[#e7bd67]">
                        <Mail className="h-4 w-4" />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-xs font-bold uppercase tracking-[0.14em] text-[#dfb967]">
                          {t.email}
                        </span>
                        <span className="mt-1 block text-base text-white/90 transition group-hover:text-[#e7bd67]">
                          {business.email}
                        </span>
                      </span>
                    </a>
                  )}
                  {business.instagram && instagramUrl && (
                    <a
                    href={instagramUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group flex items-center gap-4"
                  >
                    <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[#d6aa58]/30 bg-[#d6aa58]/8 text-[#e7bd67]">
                      <Camera className="h-4 w-4" />
                    </span>
                    <span>
                      <span className="block text-xs font-bold uppercase tracking-[0.14em] text-[#dfb967]">
                        {t.instagram}
                      </span>
                      <span className="mt-1 block text-base text-white/90 transition group-hover:text-[#e7bd67]">
                        {business.instagram}
                      </span>
                    </span>
                  </a>
                  )}
                </div>

                <div className="mt-7 grid grid-cols-2 gap-2 [&>a:last-child:nth-child(odd)]:col-span-full">
                  {bookingHref && (
                    <a
                      href={bookingHref}
                      target={booking ? "_blank" : undefined}
                      rel={booking ? "noopener noreferrer" : undefined}
                      className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-[#deb45f] px-2 text-sm font-black text-[#15140f]! transition hover:bg-[#ebc66f]"
                    >
                      <CalendarDays className="h-4 w-4" />
                      {t.book}
                    </a>
                  )}
                  {business.phone && (
                    <a
                      href={phoneHref}
                      className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-white/15 px-2 text-sm font-bold text-white/78 transition hover:border-[#d6aa58]/50 hover:text-[#e7bd67]"
                    >
                      <Phone className="h-4 w-4" />
                      {t.call}
                    </a>
                  )}
                  {hasLocation && (
                    <a
                      href={mapsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-white/15 px-2 text-sm font-bold text-white/78 transition hover:border-[#d6aa58]/50 hover:text-[#e7bd67]"
                    >
                      <Navigation className="h-4 w-4" />
                      {t.directions}
                    </a>
                  )}
                </div>
              </div>
            </Reveal>

            <Reveal delay={70}>
              <div className="h-full rounded-[24px] border border-white/10 bg-[#10130f] p-5 sm:p-6">
                <div className="flex items-center gap-3">
                  <Clock3 className="h-5 w-5 text-[#d6aa58]" />
                  <h3 className="font-serif text-2xl text-[#f4ead8]">
                    {t.hours}
                  </h3>
                </div>
                <div className="mt-5 divide-y divide-white/8">
                  {displaySite.hours.map((hour) => (
                    <div
                      key={hour.day}
                      className="flex items-center justify-between gap-2 py-3.5 text-base"
                    >
                      <span className="text-white/80">{days[lang][hour.day]}</span>
                      <span className="whitespace-nowrap font-bold tabular-nums text-[#f5e4c2]">
                        {hour.closed ? t.closed : hour.open + "–" + hour.close}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </Reveal>

            {(contactImage || hasLocation) && (
              <Reveal delay={80} className="md:col-span-2 xl:col-span-1">
                <div className="flex h-full flex-col gap-4 md:flex-row md:items-center xl:flex-col xl:items-stretch">
                  {contactImage &&
                    (hasLocation ? (
                      <a
                        href={mapsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="group relative min-h-[210px] flex-1 self-stretch overflow-hidden rounded-[24px] border border-white/10 bg-[#10130f]"
                      >
                        <img
                          src={contactImage.url}
                          alt={contactImage.alt}
                          loading="lazy"
                          className="absolute inset-0 h-full w-full object-cover transition duration-700 group-hover:scale-[1.025]"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/15 to-transparent" />
                        <div className="absolute bottom-5 left-5 right-5 flex items-center justify-between gap-4">
                          <span>
                            <span className="block font-serif text-2xl text-[#f4ead8]">
                              {brandName}
                            </span>
                            {business.address && (
                              <span className="mt-1 block text-sm text-white/95">
                                {business.address}
                              </span>
                            )}
                          </span>
                          <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#deb45f] text-[#15140f]!">
                            <Navigation className="h-4 w-4" />
                          </span>
                        </div>
                      </a>
                    ) : (
                      <div className="relative min-h-[210px] flex-1 self-stretch overflow-hidden rounded-[24px] border border-white/10 bg-[#10130f]">
                        <img
                          src={contactImage.url}
                          alt={contactImage.alt}
                          loading="lazy"
                          className="absolute inset-0 h-full w-full object-cover"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/15 to-transparent" />
                        <div className="absolute bottom-5 left-5 right-5">
                          <span className="block font-serif text-2xl text-[#f4ead8]">
                            {brandName}
                          </span>
                        </div>
                      </div>
                    ))}

                  {hasLocation && (
                    <div className="overflow-hidden rounded-[24px] border border-white/15 bg-[#10130f] md:flex-1 xl:flex-none">
                      <a
                        href={mapsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="group flex items-center justify-between gap-3 bg-[#171a15] p-4 hover:bg-[#24271f] focus-visible:-outline-offset-4!"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#deb45f] text-[#15140f]!">
                            <MapPin className="h-4 w-4" />
                          </span>
                          <span className="min-w-0">
                            <span className="block text-base font-bold text-[#f4ead8]">
                              {t.directions}
                            </span>
                            {fullAddress && (
                              <span className="mt-0.5 block text-sm text-white/80">
                                {fullAddress}
                              </span>
                            )}
                          </span>
                        </div>
                        <ArrowRight className="h-4 w-4 shrink-0 text-[#d6aa58] transition group-hover:translate-x-0.5" />
                      </a>
                      {mapEmbedUrl && (
                        <details className="group border-t border-white/10">
                          <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 px-5 text-sm font-bold text-[#e7bd67] hover:bg-[#24271f] focus-visible:-outline-offset-4! [&::-webkit-details-marker]:hidden">
                            {t.map}
                            <ChevronDown className="h-4 w-4 group-open:rotate-180" />
                          </summary>
                          <iframe
                            title={mapTitle}
                            src={mapEmbedUrl}
                            loading="lazy"
                            referrerPolicy="no-referrer-when-downgrade"
                            className="block h-60 w-full border-0"
                          />
                        </details>
                      )}
                    </div>
                  )}
                </div>
              </Reveal>
            )}
          </div>
        </div>
      </section>

      <footer className="border-t border-white/10 bg-[#060706] px-4 py-10 sm:px-8 lg:px-12">
        <div className="mx-auto max-w-[1460px]">
          <div className="flex flex-col gap-8 border-b border-white/8 pb-8 lg:flex-row lg:items-center lg:justify-between">
            <a href="#top" className="flex w-fit items-center gap-3">
              {showDonisLogo && (
                <span
                  aria-hidden="true"
                  className="h-10 w-12 shrink-0 rounded-[12px] max-[359px]:hidden sm:h-12 sm:w-14 border border-[#d6aa58]/30 bg-[#ead7ae] bg-center bg-no-repeat"
                  style={{
                    backgroundImage: "url('/donis-logo.png')",
                    backgroundSize: "82% auto",
                  }}
                />
              )}
              <span>
                <span className="block font-serif text-2xl leading-none text-[#f4ead8]">
                  {brandPrimary}
                </span>
                <span className="mt-1 block text-[8px] font-black uppercase tracking-[0.32em] text-[#d6aa58]">
                  {brandSecondary}
                </span>
              </span>
            </a>

            <nav className="flex flex-wrap gap-x-7 gap-y-3 text-sm font-semibold text-white/75">
              <a className="transition hover:text-[#e7bd67]" href="#om">
                {t.about}
              </a>
              <a className="transition hover:text-[#e7bd67]" href="#meny">
                {t.menu}
              </a>
              {galleryVisuals.length > 0 && (
                <a className="transition hover:text-[#e7bd67]" href="#galleri">
                  {t.gallery}
                </a>
              )}
              <a className="transition hover:text-[#e7bd67]" href="#kontakt">
                {t.contact}
              </a>
            </nav>

            {business.instagram && instagramUrl && (
              <a
                href={instagramUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={t.follow + " Instagram"}
                className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-white/12 text-white/80 transition hover:border-[#d6aa58]/50 hover:text-[#e7bd67]"
              >
                <Camera className="h-4 w-4" />
              </a>
            )}
          </div>

          <div className="flex flex-col gap-3 pt-6 text-xs text-white/70 sm:flex-row sm:items-center sm:justify-between">
            <span>© 2026 {brandName}. {footerLine}</span>
            {business.orgNumber && <span>Org.nr {business.orgNumber}</span>}
          </div>
        </div>
      </footer>
    </div>
  );
}
