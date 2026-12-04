import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";

export function ConfirmButton({
  label = "Delete",
  title,
  detail,
  onConfirm,
  disabled = false,
}: {
  label?: string;
  title: string;
  detail: string;
  onConfirm: () => void | Promise<void>;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  return (
    <>
      <Button size="sm" variant="ghost" disabled={disabled} onClick={() => setOpen(true)}>
        {label}
      </Button>
      <Modal open={open} onOpenChange={(next) => !pending && setOpen(next)} title={title} description={detail}>
        <p className="text-sm text-muted">This cannot be undone from this screen.</p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" disabled={pending} onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={pending}
            onClick={() => {
              setPending(true);
              void Promise.resolve(onConfirm()).finally(() => {
                setPending(false);
                setOpen(false);
              });
            }}
          >
            Confirm delete
          </Button>
        </div>
      </Modal>
    </>
  );
}
