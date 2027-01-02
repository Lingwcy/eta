import type { ReactNode } from "react";

export function SettingsPage({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div
      className={`mx-auto w-full max-w-[790px] px-6 min-[901px]:px-8 ${title ? "pt-6 pb-12 min-[901px]:pt-10" : "py-6"}`}
    >
      {title && <h2 className="text-[20px] font-semibold tracking-tight text-heading">{title}</h2>}
      <div className={title ? "mt-6" : undefined}>{children}</div>
    </div>
  );
}
