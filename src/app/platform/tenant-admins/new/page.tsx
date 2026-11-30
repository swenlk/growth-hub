import type { Metadata } from "next";

import DashboardBreadcrumb from "@/components/layout/dashboard-breadcrumb";
import { getPlatformModels } from "@/lib/db";
import { readPage, readText, withListQuery } from "@/lib/list-search";
import { requireRole } from "@/lib/rbac";
import { assertValidSlug, TenantSlugError } from "@/lib/tenant";

import { addTenantAdminAction } from "../actions";
import { TenantAdminCreateForm } from "../admin-form";

export const metadata: Metadata = {
  title: "Add admin",
};

export const dynamic = "force-dynamic";

export default async function NewTenantAdminPage({
  searchParams,
}: {
  searchParams: Promise<{ tenant?: string; page?: string }>;
}) {
  await requireRole("super_admin");
  const { Tenant } = await getPlatformModels();
  const query = await searchParams;
  const requestedTenant = readText(query.tenant, 30);
  let tenant = "";
  try {
    tenant = requestedTenant ? assertValidSlug(requestedTenant) : "";
  } catch (error) {
    if (!(error instanceof TenantSlugError)) throw error;
  }

  const organizations = await Tenant.find().sort({ name: 1 }).select("name tenant").lean();
  const selected = organizations.some((item) => item.tenant === tenant) ? tenant : "";

  return (
    <>
      <DashboardBreadcrumb
        title="Add admin"
        text="Tenant admins"
        nav="super_admin"
        hint="They receive an email address and a temporary password."
        backHref={withListQuery("/platform/tenant-admins", {
          tenant: selected,
          page: readPage(query.page),
        })}
      />
      <div className="card !h-auto">
        <TenantAdminCreateForm
          organizations={organizations.map((item) => ({ value: item.tenant, label: item.name }))}
          defaultTenant={selected}
          action={addTenantAdminAction}
        />
      </div>
    </>
  );
}
