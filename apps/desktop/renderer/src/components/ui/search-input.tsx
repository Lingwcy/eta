import { Search, X } from "lucide-react";
import { useRef, type ComponentProps, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { Input } from "./input";

type SearchInputProps = Omit<ComponentProps<typeof Input>, "variant" | "className"> & {
  onClear?: () => void;
  clearLabel?: string;
};

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (typeof ref === "function") {
    ref(value);
  } else if (ref) {
    ref.current = value;
  }
}

export function SearchInput({ onClear, clearLabel, ref, ...props }: SearchInputProps) {
  useTranslation();
  const inputRef = useRef<HTMLElement>(null);
  const canClear =
    typeof props.value === "string" &&
    props.value.length > 0 &&
    !props.disabled &&
    !props.readOnly &&
    Boolean(onClear ?? props.onValueChange);

  const handleClear = () => {
    if (!canClear) return;
    if (onClear) {
      onClear();
    } else if (props.onValueChange) {
      props.onValueChange("", {
        reason: "none",
        event: new Event("input"),
        cancel: () => {},
        allowPropagation: () => {},
        isCanceled: false,
        isPropagationAllowed: false,
        trigger: undefined,
      });
    }
    inputRef.current?.focus();
  };

  return (
    <div className="relative">
      <Search
        size={13.5}
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-2.5 z-10 -translate-y-1/2 text-muted"
      />
      <Input
        variant="search"
        ref={(node) => {
          inputRef.current = node;
          assignRef(ref, node);
        }}
        {...props}
      />
      {canClear && (
        <button
          type="button"
          aria-label={clearLabel ?? t("common:searchInput.clear")}
          onClick={handleClear}
          className="absolute top-1/2 right-1 z-10 flex size-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-[5px] text-muted outline-none transition-[color,background-color] duration-(--eta-duration-fast) hover:bg-contrast/[0.08] hover:text-heading focus-visible:ring-2 focus-visible:ring-focus-ring-400"
        >
          <X size={11.5} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
