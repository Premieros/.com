import { Check } from 'lucide-react';
import type { QrModifierGroup, QrModifierSnapshot } from './service';

/** Honest, derived view of the actual configured selections. Never changes the product photo or quote. */
export function CustomerProductBuild({ groups, selected, english }: {
  groups: QrModifierGroup[];
  selected: QrModifierSnapshot[];
  english: boolean;
}) {
  const required = groups.filter(group => group.min_selections > 0);
  const completed = required.filter(group => {
    const count = selected.filter(option => option.group_id === group.id).length;
    return count >= group.min_selections && count <= group.max_selections;
  }).length;
  const progress = required.length ? completed / required.length : 0;
  const progressText = required.length
    ? english ? `${completed} of ${required.length} required groups` : `المجموعات المطلوبة: ${completed} من ${required.length}`
    : english ? 'Optional choices' : 'اختيارات إضافية';
  return <section className="customer-build-preview" aria-label={english ? 'Customize your item' : 'خصص صنفك'}>
    <div className="customer-build-heading">
      <h3>{english ? 'Your choices' : 'اختياراتك'}</h3>
      <span role="status" aria-live="polite">{progressText}</span>
    </div>
    {required.length > 0 && <div className="customer-build-progress" role="progressbar"
      aria-label={english ? 'Required options completed' : 'اكتمال الاختيارات الإلزامية'} aria-valuemin={0}
      aria-valuemax={required.length} aria-valuenow={completed}>
      <span style={{ transform: `scaleX(${progress})` }} />
    </div>}
    {selected.length > 0 ? <ul className="customer-build-selection" aria-label={english ? 'Selected options' : 'الإضافات المختارة'}>
      {selected.map(option => <li key={option.option_id}>
        <Check aria-hidden="true" size={16} strokeWidth={2} />
        <span><small><bdi>{english ? option.group_name_en || option.group_name : option.group_name}</bdi></small>
          <strong><bdi>{english ? option.option_name_en || option.option_name : option.option_name}</bdi></strong></span>
      </li>)}
    </ul> : <p>{english ? 'Choose an option below to build your item.' : 'اختر الإضافات من القائمة لتخصيص الصنف.'}</p>}
  </section>;
}
