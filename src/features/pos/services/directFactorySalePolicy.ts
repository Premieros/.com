/** Only an explicitly configured, active factory sales desk is eligible.
 * The server repeats this business-profile check during the atomic sale.
 * Unknown metadata must not loosen the normal shift requirement. */
export function explicitShiftlessFactoryRuntime(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const { business_type, business_profile } = value as Record<string, unknown>;
  if (business_type !== 'food_manufacturing' && business_type !== 'carton_manufacturing') return false;
  if (!business_profile || typeof business_profile !== 'object') return false;
  const caps = (business_profile as Record<string, unknown>).capabilities;
  return Array.isArray(caps) && caps.every(cap => typeof cap === 'string') && caps.includes('wholesale_sales') && !caps.includes('shifts');
}
