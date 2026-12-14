"use client";

import { ArrowRight, Globe2 } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

import styles from "./marketplace-header.module.css";

import {
  getAlternateLocalePath,
  getLocalizedRoute,
  getPublicNavigation,
  isAuthSurfacePath,
  localeCopy,
  type PublicLocale,
} from "@/lib/public-locale";

type HeaderProps = {
  locale: PublicLocale;
  consumptionOnly?: boolean;
};

const marketplaceNavigation = {
  sv: [
    { label: "Hitta företag", href: "/foretag/listad" },
    { label: "Populära tjänster", href: "/#populara-tjanster" },
    { label: "Så fungerar det", href: "/#sa-fungerar" },
    { label: "Om oss", href: "/om" },
  ],
  en: [
    { label: "Find businesses", href: "/en/companies" },
    { label: "Popular services", href: "/en#populara-tjanster" },
    { label: "How it works", href: "/en#sa-fungerar" },
    { label: "About us", href: "/en/about" },
  ],
} as const;

export function Header({ locale, consumptionOnly = false }: HeaderProps) {
  const pathname = usePathname();
  const menuRef = useRef<HTMLDetailsElement>(null);
  const copy = localeCopy[locale];
  const marketplaceHome = pathname === "/" || pathname === "/en";
  const marketplaceSearch = pathname === "/foretag/listad" || pathname === "/en/companies";
  const marketplaceContext = marketplaceHome || marketplaceSearch || isAuthSurfacePath(pathname);
  const navigation = marketplaceContext ? marketplaceNavigation[locale] : getPublicNavigation(locale, consumptionOnly);
  const alternateLocalePath = getAlternateLocalePath(pathname);
  const homeHref = getLocalizedRoute("/", locale);
  const signupHref = getLocalizedRoute("/skapa-konto", locale);
  const businessHref = getLocalizedRoute("/for-foretag", locale);
  const primaryHref = marketplaceContext ? businessHref : signupHref;
  const primaryLabel = marketplaceContext ? (locale === "en" ? "For businesses" : "För företag") : copy.primaryCtaLabel;
  const loginHref = locale === "en" ? "/logga-in?lang=en" : "/logga-in?lang=sv";

  function closeMenu() {
    menuRef.current?.removeAttribute("open");
  }

  useEffect(() => {
    closeMenu();
  }, [pathname]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && menuRef.current?.open) {
        closeMenu();
        menuRef.current.querySelector("summary")?.focus();
      }
    }

    function handleOutside(event: PointerEvent) {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) closeMenu();
    }
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("pointerdown", handleOutside);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("pointerdown", handleOutside);
    };
  }, []);

  return (
    <header className={marketplaceHome || marketplaceSearch ? styles.header : styles.solidHeader}>
      <div className={styles.bar} style={{ paddingTop: "calc(0.75rem + env(safe-area-inset-top))" }}>
        <Link href={homeHref} aria-label={copy.homeLabel}>
          <span className={styles.logo}>
            <svg viewBox="0 0 49 32" fill="currentColor" aria-hidden="true">
              <path d="M17 31 26 1h14c14 0 9 21-4 21h-7l-3 9zm14-16h5c4 0 6-7 2-7h-5zM10 5h16l-1 3H8zm-5 8h18l-1 3H3zm-4 8h19l-1 3H0z" fillRule="evenodd" />
            </svg>
            Proffera
          </span>
        </Link>
        <nav className={styles.nav} aria-label={copy.navigationLabel}>
          {navigation.map((item) => (
            <Link key={item.href} href={item.href}>{item.label}</Link>
          ))}
        </nav>
        <div className={styles.actions}>
          {alternateLocalePath ? (
            <a href={alternateLocalePath} aria-label={copy.languageLabel} className={styles.language}>
              <Globe2 aria-hidden="true" />
              {locale === "en" ? "SV" : "EN"}
            </a>
          ) : null}
          <Link href={loginHref}>{copy.loginLabel}</Link>
          <Link href={primaryHref} className={styles.business}>
            {primaryLabel}<ArrowRight aria-hidden="true" />
          </Link>
        </div>

        <details ref={menuRef} className="relative lg:hidden">
          <summary className={styles.toggle}>
            <span className="sr-only">{copy.menuLabel}</span>
          </summary>
          <nav className={styles.dropdown} aria-label={copy.mobileNavigationLabel}>
            {navigation.map((item) => (
              <Link key={item.href} href={item.href} onClick={closeMenu}>
                {item.label}<ArrowRight aria-hidden="true" />
              </Link>
            ))}
            {alternateLocalePath ? (
              <a href={alternateLocalePath} onClick={closeMenu}>
                {locale === "en" ? "Svenska" : "English"}<Globe2 aria-hidden="true" />
              </a>
            ) : null}
            <Link href={primaryHref} onClick={closeMenu} className={styles.menuCta}>
              {primaryLabel}<ArrowRight aria-hidden="true" />
            </Link>
          </nav>
        </details>
      </div>
    </header>
  );
}
