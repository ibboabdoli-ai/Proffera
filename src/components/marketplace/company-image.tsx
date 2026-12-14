"use client";

import { useState, type ReactNode } from "react";

// A failed CDN URL should not hide a different company's image after navigation.
export function CompanyImage({
  src, alt, className, children, lazy = false,
}: {
  src?: string | null;
  alt: string;
  className?: string;
  children: ReactNode;
  lazy?: boolean;
}) {
  const [failedUrl, setFailedUrl] = useState<string>();
  if (!src || src === failedUrl) return children;

  // Public uploads can come from tenant-specific Blob/CDN hosts.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={alt} loading={lazy ? "lazy" : "eager"} className={className} onError={() => setFailedUrl(src)} />;
}
