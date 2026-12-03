import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

/**
 * Custom (user-defined) profile fields, stored in public.custom_profile_fields
 * and kept apart from the LLM-extracted company_profiles columns.
 *
 * GET    /api/custom-fields?company=<folder name> → { fields: [...] }
 * POST   { company, label, value? }               → creates the field
 * PATCH  { id, label?, value? }                   → updates label and/or value
 * DELETE ?id=<uuid>                               → deletes the field
 */
export async function GET(request: Request) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const company = new URL(request.url).searchParams.get("company");
  if (!company) {
    return NextResponse.json({ error: "company is required" }, { status: 400 });
  }
  const { data, error } = await supabase
    .from("custom_profile_fields")
    .select("id, label, value, updated_at")
    .eq("user_id", auth.user.id)
    .eq("company", company)
    .order("label", { ascending: true });
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  return NextResponse.json({ fields: data ?? [] });
}

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const body = (await request.json().catch(() => null)) as {
    company?: string;
    label?: string;
    value?: string;
  } | null;
  const company = body?.company?.trim();
  const label = body?.label?.trim();
  if (!company || !label) {
    return NextResponse.json(
      { error: "company and label are required" },
      { status: 400 },
    );
  }
  const { data, error } = await supabase
    .from("custom_profile_fields")
    .insert({
      user_id: auth.user.id,
      company,
      label,
      value: body?.value?.trim() || null,
    })
    .select("id, label, value, updated_at")
    .single();
  if (error) {
    const duplicate = error.code === "23505";
    return NextResponse.json(
      { error: duplicate ? `A field named "${label}" already exists.` : error.message },
      { status: duplicate ? 409 : 500 },
    );
  }
  return NextResponse.json({ field: data }, { status: 201 });
}

export async function PATCH(request: Request) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const body = (await request.json().catch(() => null)) as {
    id?: string;
    label?: string;
    value?: string | null;
  } | null;
  if (!body?.id) {
    return NextResponse.json({ error: "id is required" }, { status: 400 });
  }
  const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (typeof body.label === "string" && body.label.trim()) {
    updates.label = body.label.trim();
  }
  if (body.value !== undefined) {
    updates.value = body.value === null ? null : String(body.value).trim() || null;
  }
  const { data, error } = await supabase
    .from("custom_profile_fields")
    .update(updates)
    .eq("id", body.id)
    .eq("user_id", auth.user.id)
    .select("id, label, value, updated_at")
    .single();
  if (error) {
    const duplicate = error.code === "23505";
    return NextResponse.json(
      { error: duplicate ? "A field with that name already exists." : error.message },
      { status: duplicate ? 409 : 500 },
    );
  }
  return NextResponse.json({ field: data });
}

export async function DELETE(request: Request) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const id = new URL(request.url).searchParams.get("id");
  if (!id) {
    return NextResponse.json({ error: "id is required" }, { status: 400 });
  }
  const { error } = await supabase
    .from("custom_profile_fields")
    .delete()
    .eq("id", id)
    .eq("user_id", auth.user.id);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
