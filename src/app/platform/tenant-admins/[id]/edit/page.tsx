import type { Metadata } from "next";
import { notFound } from "next/navigation";

import DashboardBreadcrumb from "@/components/layout/dashboard-breadcrumb";
import { KeycloakAdminError, listTenantAdmins } from "@/lib/keycloak-admin";
import { readPage, readText, withListQuery } from "@/lib/list-search";
import { requireRole } from "@/lib/rbac";
import { assertValidSlug, TenantSlugError } from "@/lib/tenant";

import { updateTenantAdminAction } from "../../actions";
import { TenantAdminEditForm } from "../../edit-form";

export const metadata: Metadata = {
  title: "Edit admin",
};

export const dynamic = "force-dynamic";

const userIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function EditTenantAdminPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tenant?: string; page?: string }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  if (!userIdPattern.test(id)) notFound();

  let tenant = "";
  try {
    tenant = assertValidSlug(readText(query.tenant, 30));
  } catch (error) {
    if (error instanceof TenantSlugError) notFound();
    throw error;
  }

  await requireRole("super_admin");
  let admins;
  try {
    admins = await listTenantAdmins(tenant);
  } catch (error) {
    if (error instanceof KeycloakAdminError) notFound();
    throw error;
  }
  const admin = admins.find((item) => item.id === id);
  if (!admin) notFound();

  return (
    <>
      <DashboardBreadcrumb
        title="Edit admin"
        text="Tenant admins"
        nav="super_admin"
        hint="Email stays the sign-in name."
        backHref={withListQuery("/platform/tenant-admins", {
          tenant,
          page: readPage(query.page),
        })}
      />
      <div className="card !h-auto">
        <TenantAdminEditForm
          userId={admin.id}
          tenant={tenant}
          name={admin.name}
          email={admin.email}
          status={admin.enabled ? "active" : "disabled"}
          createdAt={admin.createdAt}
          action={updateTenantAdminAction}
        />
      </div>
    </>
  );
}
