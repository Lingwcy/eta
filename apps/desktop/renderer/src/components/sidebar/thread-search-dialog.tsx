import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { lazy, Suspense, useState } from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import type { SearchDialogProps } from "./search-dialog-props";

const ThreadSearchContent = lazy(() =>
  import("./thread-search-content").then((module) => ({ default: module.ThreadSearchContent })),
);

/** Pass `open` to control it from elsewhere; otherwise it brings its own trigger. */
export function ThreadSearchDialog({
  open: controlled,
  onOpenChange,
  ...props
}: SearchDialogProps & { open?: boolean; onOpenChange?: (open: boolean) => void }) {
  useTranslation();
  const [internal, setInternal] = useState(false);
  const open = controlled ?? internal;
  const setOpen = (next: boolean) => {
    setInternal(next);
    onOpenChange?.(next);
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {controlled === undefined && (
        <DialogTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-xs"
              title={t("navigation:threadSearchDialog.searchChats")}
              aria-label={t("navigation:threadSearchDialog.searchChats")}
            />
          }
        >
          <Search size={16} aria-hidden="true" />
        </DialogTrigger>
      )}
      {open && (
        <Suspense
          fallback={
            <DialogContent>
              <DialogTitle className="sr-only">
                {t("navigation:threadSearchDialog.searchChats")}
              </DialogTitle>
              <p className="p-4 text-sm text-muted">
                {t("navigation:threadSearchDialog.loadingSearch")}
              </p>
            </DialogContent>
          }
        >
          <ThreadSearchContent {...props} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </Dialog>
  );
}
