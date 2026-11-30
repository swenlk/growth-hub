"use client";

import { useActionState } from "react";

import { AccountCreated } from "@/components/account-created";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchableSelect, type SearchableOption } from "@/components/ui/searchable-select";
import { emptyAccountFormState, type AccountFormState } from "@/lib/form-state";

export function TenantAdminCreateForm({
  organizations,
  defaultTenant,
  action,
}: {
  organizations: SearchableOption[];
  defaultTenant: string;
  action: (previous: AccountFormState, formData: FormData) => Promise<AccountFormState>;
}) {
  const [state, formAction, pending] = useActionState(action, emptyAccountFormState);

  return (
    <form action={formAction} className="space-y-4">
      <div className="grid items-start gap-4 lg:grid-cols-3">
        <label className="grid gap-2 text-sm font-medium">
          <span className="flex h-6 items-center">Organization</span>
          <SearchableSelect
            name="tenant"
            ariaLabel="Organization"
            required
            defaultValue={defaultTenant}
            placeholder="Select organization"
            options={[{ value: "", label: "Select organization" }, ...organizations]}
          />
        </label>
        <label className="grid gap-2 text-sm font-medium">
          <span className="flex h-6 items-center">Name</span>
          <Input name="name" required maxLength={120} />
        </label>
        <label className="grid gap-2 text-sm font-medium">
          <span className="flex h-6 items-center">Email</span>
          <Input name="email" type="email" required maxLength={254} />
        </label>
      </div>
      {state.error ? <p className="text-sm text-destructive">{state.error}</p> : null}
      {state.created ? (
        <AccountCreated email={state.created.email} temporaryPassword={state.created.temporaryPassword} />
      ) : null}
      <Button type="submit" disabled={pending}>
        {pending ? "Adding…" : "Add admin"}
      </Button>
    </form>
  );
}
