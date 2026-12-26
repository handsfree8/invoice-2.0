-- Public, read-only lookup used by view.html (the "Copy Link" invoice page).
-- Anyone holding an invoice's UUID can read that one invoice and its line items;
-- nothing else is exposed (no user_id, property or ticket data).
create or replace function public.public_invoice_lookup(p_id uuid)
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select json_build_object(
    'invoice_number',      i.invoice_number,
    'invoice_date',        i.invoice_date,
    'client_name',         i.client_name,
    'payment_status',      i.payment_status,
    'subtotal',            i.subtotal,
    'tax_rate',            i.tax_rate,
    'tax_amount',          i.tax_amount,
    'discount_rate',       i.discount_rate,
    'discount_amount',     i.discount_amount,
    'total',               i.total,
    'payment_link',        i.payment_link,
    'payment_method',      i.payment_method,
    'terms',               i.terms,
    'warranty_disclaimer', i.warranty_disclaimer,
    'notes',               i.notes,
    'items', coalesce((
      select json_agg(json_build_object(
        'description', it.description,
        'qty',         it.qty,
        'unit_price',  it.unit_price,
        'line_total',  it.line_total
      ) order by it.position)
      from public.invoice_items it
      where it.invoice_id = i.id
    ), '[]'::json)
  )
  from public.invoices i
  where i.id = p_id;
$$;

revoke all on function public.public_invoice_lookup(uuid) from public;
grant execute on function public.public_invoice_lookup(uuid) to anon, authenticated;
