import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { Input, Select, Textarea } from '@/components/Input';
import { BusinessAttributesFields } from '@/features/shared/BusinessAttributesFields';

vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ lang: 'ar' }) }));
vi.mock('@/core/modules/OrganizationModulesContext', async () => {
  const { BUSINESS_RUNTIME_PROFILES } = await import('@/core/organizations/businessProfileRuntime');
  return {
    useOrganizationModules: () => ({
      runtime: { runtimeFields: BUSINESS_RUNTIME_PROFILES.carton_manufacturing.fields },
    }),
  };
});

it('marks only required fields and keeps their accessible names and native validation', () => {
  render(
    <form>
      <Input label="Organization name" required />
      <Select label="نوع النشاط" required>
        <option value="">اختر النشاط</option>
      </Select>
      <Textarea label="Specifications" required />
      <Input label="Optional phone" />
      <Select label="Optional status"><option>Draft</option></Select>
      <Textarea label="Optional notes" />
    </form>,
  );

  const organization = screen.getByRole('textbox', { name: 'Organization name' });
  const activity = screen.getByRole('combobox', { name: 'نوع النشاط' });
  const specifications = screen.getByRole('textbox', { name: 'Specifications' });
  for (const field of [organization, activity, specifications]) {
    expect(field).toBeRequired();
    expect(field).toBeInvalid();
    const label = document.querySelector(`label[for="${field.id}"]`);
    expect(label?.querySelector('[aria-hidden="true"]')).toHaveTextContent('*');
  }
  for (const field of [
    screen.getByRole('textbox', { name: 'Optional phone' }),
    screen.getByRole('combobox', { name: 'Optional status' }),
    screen.getByRole('textbox', { name: 'Optional notes' }),
  ]) {
    expect(field).not.toBeRequired();
    expect(document.querySelector(`label[for="${field.id}"]`)?.querySelector('[aria-hidden="true"]')).toBeNull();
  }
});


it('shows the required-marker legend and markers for the actual CRAFTY Arabic product specifications', () => {
  render(<BusinessAttributesFields entity="product" value={{}} onChange={() => {}} />);
  expect(screen.getByText('الحقول المعلّمة بـ * مطلوبة.')).toBeVisible();
  for (const name of ['الطول الداخلي (مم)', 'العرض الداخلي (مم)', 'الارتفاع الداخلي (مم)']) {
    const field = screen.getByRole('spinbutton', { name });
    expect(field).toBeRequired();
    expect(document.querySelector(`label[for="${field.id}"]`)?.querySelector('[aria-hidden="true"]')).toHaveTextContent('*');
  }
  expect(screen.getByRole('textbox', { name: 'درجة / تركيب الورق' })).toBeRequired();
  expect(screen.getByRole('combobox', { name: 'شكل الكرتونة' })).not.toBeRequired();
});
