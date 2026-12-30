export type ErrorLanguage = 'ar' | 'en';

const ARABIC_RE = /[\u0600-\u06FF]/;
const TECHNICAL_MARKERS = [
  'permission_denied',
  'target_out_of_scope',
  'branch_access_denied',
  'role_not_assignable',
  'unknown_role',
  'violates row-level security',
  'duplicate key',
  'foreign key',
  'invalid input syntax',
  'postgres',
  'postgrest',
  'jwt',
  'fetch failed',
  'failed to fetch',
  'networkerror',
  'timeout',
  'relation "',
  'column "',
  'sqlstate',
  'pgrst',
  '42p01',
  '42703',
  '23505',
  '23503',
  '23514',
];

const permissionLabels: Record<string, { ar: string; en: string }> = {
  'users.create': { ar: 'إنشاء المستخدمين', en: 'Create users' },
  'users.manage': { ar: 'إدارة المستخدمين', en: 'Manage users' },
  'users.branches.manage': { ar: 'إدارة فروع المستخدمين', en: 'Manage user branch access' },
  'pos.payment.take': { ar: 'تحصيل المدفوعات', en: 'Take payments' },
  'pos.view': { ar: 'عرض نقطة البيع', en: 'View POS' },
  'pos.order.create': { ar: 'إنشاء الطلبات', en: 'Create orders' },
  'pos.order.edit': { ar: 'تعديل الطلبات', en: 'Edit orders' },
  'pos.order.transfer': { ar: 'نقل الطلبات والأصناف بين الطاولات', en: 'Transfer orders and items between tables' },
  'pos.cancel_order': { ar: 'إلغاء الطلبات', en: 'Cancel orders' },
  'pos.void': { ar: 'إلغاء الأصناف', en: 'Void order items' },
  'pos.send_kitchen': { ar: 'إرسال الطلب للمطبخ', en: 'Send orders to kitchen' },
  'pos.receipt.print': { ar: 'طباعة الإيصالات', en: 'Print receipts' },
  'pos.kds_view': { ar: 'عرض شاشة المطبخ', en: 'View kitchen display' },
  'pos.kds_update': { ar: 'تحديث حالة المطبخ', en: 'Update kitchen status' },
  'approvals.review': { ar: 'مراجعة واعتماد الطلبات', en: 'Review approvals' },
  'settings.manage': { ar: 'إدارة الإعدادات', en: 'Manage settings' },
  'recipes.manage': { ar: 'إدارة الوصفات', en: 'Manage recipes' },
  'products.create': { ar: 'إنشاء المنتجات', en: 'Create products' },
  'products.edit': { ar: 'تعديل المنتجات', en: 'Edit products' },
  'inventory.adjust': { ar: 'تعديل المخزون', en: 'Adjust inventory' },
  'shifts.open': { ar: 'فتح الشفت', en: 'Open shift' },
  'shifts.close': { ar: 'إغلاق الشفت', en: 'Close shift' },
};

const messages: Record<string, { ar: string; en: string }> = {
  // Codes emitted by Premier’s existing catalog, kitchen and business-day contracts.
  INVALID_PRODUCT_TYPE: {
    ar: "نوع المنتج غير صالح. اختر منتجًا بمكونات أو بدون مكونات.",
    en: "Invalid product type. Choose a product with or without ingredients.",
  },
  CATEGORY_NOT_FOUND: {
    ar: "الفئة المحددة غير موجودة. حدّث قائمة الفئات واختر فئة متاحة.",
    en: "The selected category no longer exists. Reload categories and choose an available category.",
  },
  INVALID_UNITS: {
    ar: "وحدات المنتج غير صحيحة. راجع الوحدات ومعاملات التحويل قبل الحفظ.",
    en: "Product units are invalid. Review units and conversion factors before saving.",
  },
  INVALID_UNIT_LINK: {
    ar: "ربط وحدات المنتج غير صحيح. راجع الوحدة ومعامل التحويل.",
    en: "The product unit link is invalid. Check the unit and conversion factor.",
  },
  NO_BASE_UNIT: {
    ar: "لم تحدد وحدة أساسية للمنتج. اختر الوحدة الأساسية قبل الحفظ.",
    en: "The product has no base unit. Select a base unit before saving.",
  },
  UNIT_NOT_FOUND: {
    ar: "الوحدة المحددة غير موجودة. حدّث القائمة وراجع الوحدة المسجلة للصنف.",
    en: "The selected unit no longer exists. Refresh the list and check the unit configured for the item.",
  },
  DUPLICATE_UNIT_LINK: {
    ar: "تم اختيار الوحدة أكثر من مرة. احذف الربط المكرر ثم احفظ.",
    en: "A unit is selected more than once. Remove the duplicate unit link before saving.",
  },
  DUPLICATE_ROW: {
    ar: "توجد بيانات مكررة. راجع الاسم أو الكود أو الرقم قبل الحفظ.",
    en: "Duplicate data exists. Review the name, code or number before saving.",
  },
  REFERENCED_ROW_MISSING: {
    ar: "إحدى البيانات المرتبطة لم تعد موجودة. حدّث الصفحة وأعد اختيار البيانات المرتبطة.",
    en: "A linked record no longer exists. Reload the page and reselect the linked records.",
  },
  USER_BRANCH_MISMATCH: {
    ar: "يوجد مستخدم غير نشط أو غير مسموح له بالفرع المحدد. أعد فتح تعيينات المحطة واختر المستخدمين المتاحين ثم احفظ.",
    en: "A user is inactive or no longer has branch access. Reopen station assignments, select available users, then save.",
  },
  CATEGORY_BRANCH_MISMATCH: {
    ar: "إحدى الفئات لا تتبع الفرع المحدد. أعد فتح التعيينات واختر فئات الفرع نفسه.",
    en: "A category does not belong to the selected branch. Reopen assignments and choose categories in this branch.",
  },
  STATION_BRANCH_MISMATCH: {
    ar: "المحطة غير نشطة أو لا تتبع الفرع المحدد. راجع الفرع وحالة المحطة قبل الحفظ.",
    en: "The station is inactive or outside the selected branch. Check the branch and station status before saving.",
  },
  ASSIGNMENTS_LOAD_FAILED: {
    ar: "تعذر تحميل تعيينات محطات المطبخ. تأكد من اختيار الفرع وأعد فتح الصفحة؛ إذا تكرر الخطأ أبلغ المسؤول باسم الفرع.",
    en: "Kitchen assignments could not be loaded. Check the branch and reopen the page; if it persists, report the branch to an administrator.",
  },
  EDITOR_CONTEXT_LOAD_FAILED: {
    ar: "تعذر تحميل المستخدمين والفئات المتاحة للمحطة. أعد فتح نافذة التعيينات قبل تعديلها.",
    en: "Available users and categories could not be loaded. Reopen the assignments dialog before editing.",
  },
  ASSIGNMENT_SAVE_FAILED: {
    ar: "تعذر تأكيد حفظ تعيينات المحطة. أعد فتح التعيينات للتحقق مما تم حفظه قبل إعادة المحاولة.",
    en: "Station assignment saving could not be confirmed. Reopen assignments to check what was saved before retrying.",
  },
  BUSINESS_DAY_NOT_FINISHED: {
    ar: "لم يحن موعد إغلاق يوم العمل حسب إعدادات الفرع. راجع تاريخ اليومية وموعد الإغلاق التلقائي؛ لا تغلق الوردية لتقديم الموعد.",
    en: "The configured business-day cutoff has not arrived. Check the business date and automatic closing time; do not close the shift to force it.",
  },
  AUTH_REQUIRED: {
    ar: 'انتهت جلسة الدخول أو لم يتم تسجيل الدخول. سجّل الدخول مرة أخرى ثم حاول.',
    en: 'Your session is missing or expired. Sign in again and retry.',
  },
  WORK_AUTHORIZATION_REQUIRED: {
    ar: 'تم إيقاف تصريح العمل لهذا الفرع. انتظر موافقة المسؤول قبل متابعة العمل.',
    en: 'Work authorization for this branch is not active. Wait for an authorized reviewer before continuing.',
  },
  PERMISSION_DENIED: {
    ar: 'حسابك لا يملك إذن تنفيذ العملية. اطلب من مسؤول الفرع مراجعة صلاحياتك.',
    en: 'Your account cannot perform this action. Ask your branch administrator to review your permissions.',
  },
  TARGET_OUT_OF_SCOPE: {
    ar: 'لا يمكنك إدارة هذا السجل لأنه يتبع فرعًا خارج الفروع المسموح لك بها.',
    en: 'You cannot manage this record because it belongs to a branch outside your allowed scope.',
  },
  BRANCH_ACCESS_DENIED: {
    ar: 'هذا الفرع غير موجود ضمن الفروع المسموح لك بإدارتها.',
    en: 'This branch is outside the branches you are allowed to manage.',
  },
  ROLE_NOT_ASSIGNABLE: {
    ar: 'لا يمكن تعيين هذا الدور في الفرع المحدد. اختر دورًا صالحًا لهذا الفرع.',
    en: 'This role cannot be assigned in the selected branch. Choose a role valid for that branch.',
  },
  UNKNOWN_ROLE: {
    ar: 'الدور المحدد غير موجود أو غير نشط.',
    en: 'The selected role does not exist or is inactive.',
  },
  EMAIL_TAKEN: {
    ar: 'البريد الإلكتروني مستخدم بالفعل لمستخدم آخر.',
    en: 'This email address is already used by another user.',
  },
  USERNAME_TAKEN: {
    ar: 'اسم المستخدم مستخدم بالفعل. اختر اسمًا مختلفًا.',
    en: 'This username is already in use. Choose a different one.',
  },
  EMAIL_REQUIRED: {
    ar: 'أدخل البريد الإلكتروني أولًا.',
    en: 'Enter an email address first.',
  },
  USER_CREATION_DISABLED: {
    ar: 'إنشاء مستخدمين جدد متوقف حاليًا من إعدادات النظام.',
    en: 'Creating new users is currently disabled in system settings.',
  },
  LAST_ADMIN: {
    ar: 'لا يمكن حذف أو تعطيل آخر Super Admin في النظام.',
    en: 'The last Super Admin cannot be deleted or disabled.',
  },
  AT_LEAST_ONE_BRANCH: {
    ar: 'يجب اختيار فرع واحد على الأقل للمستخدم.',
    en: 'Select at least one branch for the user.',
  },
  KITCHEN_STATION_NOT_CONFIGURED: {
    ar: 'الطلب ما اتبعتش للمطبخ لأن فيه صنف من غير محطة تحضير صالحة. لو الصنف للتحضير، راجع ربط فئته بمحطة نشطة في الفرع. لو للبيع فقط، ما تبعتوش للمطبخ.',
    en: 'The order was not sent to the kitchen because an item has no valid prep station. For prep items, link the category to an active station in this branch. Retail-only items do not belong in the kitchen.',
  },
  WAREHOUSE_NOT_FOUND: {
    ar: 'الطلب ما اتبعتش للمطبخ لأن مفيش مخزن نشط للفرع. اطلب من مسؤول الفرع مراجعة إعدادات المخزن.',
    en: 'The order was not sent to the kitchen because the branch has no active warehouse. Ask the branch administrator to check warehouse settings.',
  },
  KITCHEN_PRINT_SCOPE_DENIED: {
    ar: 'تعذّر إرسال الطلب للطباعة بسبب صلاحية الإرسال أو نطاق الفرع. راجع الفرع المختار وصلاحية إرسال الطلب للمطبخ.',
    en: 'The order could not be sent to the print queue because of branch access or kitchen-send permissions. Check the selected branch and your permissions.',
  },
  KITCHEN_PRINT_DELTA_IDENTITY_MISSING: {
    ar: 'بريمير ما قدرش يربط تذكرة المطبخ بحركة الأصناف عشان يمنع التكرار. ما تعيدش الإرسال قبل ما تراجع حالة الطلب مع الدعم.',
    en: 'Premier could not link the kitchen ticket to the item movement and prevent duplicates. Check the order with support before resending.',
  },
  KITCHEN_PRINT_ENQUEUE_FAILED: {
    ar: 'بريمير ما قدرش يضيف تذكرة المطبخ لطابور الطباعة. راجع حالة إرسال الطلب قبل ما تعيد المحاولة.',
    en: 'Premier could not add the kitchen ticket to the print queue. Check the order’s send status before retrying.',
  },
  PRINT_API_CONTEXT_HTTP_502: {
    ar: 'خدمة الطباعة لم تستجب (502). ده خطأ في اتصال بريمير بالخدمة، مش رسالة إن اسم الطابعة غلط. راجع حالة الطلب قبل التكرار.',
    en: 'The print service did not respond (502). This is a service connection error, not a printer name error. Check the order before retrying.',
  },
  WAREHOUSE_BRANCH_MISMATCH: {
    ar: 'المستودع المحدد لا يتبع الفرع المختار. اختر مستودعًا من نفس الفرع.',
    en: 'The selected warehouse does not belong to the selected branch.',
  },
  SUPPLIER_BRANCH_MISMATCH: {
    ar: 'المورد المحدد لا يتبع الفرع المختار. اختر موردًا من نفس الفرع.',
    en: 'The selected supplier does not belong to the selected branch.',
  },
  PURCHASE_BRANCH_REQUIRED: {
    ar: 'يجب تحديد الفرع قبل حفظ فاتورة المشتريات.',
    en: 'Select a branch before saving the purchase invoice.',
  },
  INSUFFICIENT_STOCK: {
    ar: 'الكمية المطلوبة أكبر من المتاح في المخزون. قلّل الكمية أو اطلب مراجعة الرصيد مع مسؤول المخزون.',
    en: 'Stock is too low for this quantity. Reduce the quantity or ask the inventory manager to check the balance.',
  },
  WAREHOUSE_REQUIRED: {
    ar: 'اختر مستودع العملية من الفرع الحالي. لو القائمة فارغة، اطلب من المسؤول إعداد مستودع للفرع.',
    en: 'Select a warehouse in the current branch. If the list is empty, ask an administrator to set up a branch warehouse.',
  },
  SUPPLIER_REQUIRED: {
    ar: 'اختر المورد قبل حفظ فاتورة المشتريات.',
    en: 'Select the supplier before saving the purchase invoice.',
  },
  POS_FALLBACK_COUNT_UNIT_NOT_CONFIGURED: {
    ar: 'وحدة العد المطلوبة لإنشاء الخامة غير متاحة. اطلب من مسؤول النظام تفعيل وحدة القياس (وحدة)، وراجع حالة العملية قبل إعادة المحاولة.',
    en: 'The required count measurement unit is unavailable. Ask an administrator to activate the count unit, and check the operation status before retrying.',
  },
  INSUFFICIENT_RAW_MATERIAL_STOCK: {
    ar: 'رصيد إحدى الخامات لا يكفي للكمية المطلوبة. قلّل الكمية أو راجع توافر الخامات مع مسؤول المخزون.',
    en: 'There are not enough raw materials for that quantity. Reduce the quantity or check availability with the inventory manager.',
  },
  INSUFFICIENT_UNIT_STOCK: {
    ar: 'رصيد إحدى الوحدات المخزنية لا يكفي. قلّل الكمية أو راجع الرصيد مع مسؤول المخزون.',
    en: 'An inventory unit has insufficient stock. Reduce the quantity or check its balance with the inventory manager.',
  },
  INSUFFICIENT_PRODUCT_STOCK: {
    ar: 'رصيد المنتج لا يكفي. قلّل الكمية أو راجع الرصيد مع مسؤول المخزون.',
    en: 'Product stock is too low. Reduce the quantity or check the balance with the inventory manager.',
  },
  PRODUCT_STOCK_CHANGED_DURING_SALE: {
    ar: 'تغير رصيد المنتج أثناء البيع. حدّث الأصناف وراجع الكمية المتاحة قبل التأكيد.',
    en: 'Product stock changed during the sale. Refresh the items and check the available quantity before confirming.',
  },
  RAW_STOCK_CHANGED_DURING_SALE: {
    ar: 'تغير رصيد الخامات أثناء البيع. حدّث الطلب وراجع الكميات المتاحة قبل التأكيد.',
    en: 'Raw material stock changed during the sale. Refresh the order and check available quantities before confirming.',
  },
  TRANSFER_STOCK_RACE: {
    ar: 'تغير رصيد مستودع المصدر أثناء التحويل. اعرض الرصيد الحالي وراجع الكمية قبل إعادة الاعتماد.',
    en: 'The source warehouse balance changed during the transfer. Check current stock and quantity before approving again.',
  },
  TARGET_TABLE_OCCUPIED: {
    ar: 'الطاولة المختارة عليها طلب مفتوح. اختر طاولة فارغة، أو استخدم دمج الطلبات لو عندك الصلاحية.',
    en: 'The selected table has an open order. Choose an empty table or use Merge Orders if permitted.',
  },
  SPLIT_PAYMENT_TOTAL_MISMATCH: {
    ar: 'مجموع مبالغ الدفع المقسّم لا يساوي المبلغ المطلوب. راجع قيمة كل وسيلة دفع.',
    en: 'The split amounts do not add up to the amount due. Check the amount for each payment method.',
  },
  PAYMENT_APPROVAL_REQUIRED: {
    ar: 'وسيلة الدفع دي تحتاج موافقة. افتح قائمة الموافقات وانتظر اعتماد المبلغ قبل التحصيل.',
    en: 'This payment method needs approval. Open the approval list and wait for the amount to be approved before collecting payment.',
  },
  PAYMENT_APPROVAL_SCOPE_MISMATCH: {
    ar: 'الموافقة الحالية لا تطابق عملية الدفع. راجع الطلب والمبلغ واطلب موافقة لهذه العملية.',
    en: 'The current approval does not match this payment. Check the order and amount and request approval for this payment.',
  },
  SPLIT_MANUAL_PAYMENT_UNSUPPORTED: {
    ar: 'وسيلة الدفع التي تحتاج اعتمادًا لا يمكن جمعها مع وسائل أخرى. استخدمها منفردة أو اختر وسائل دفع مدعومة للتقسيم.',
    en: 'A payment method that needs manual approval cannot be combined with others. Use it on its own or select supported split methods.',
  },
  INVALID_PAYMENT_METHOD: {
    ar: 'وسيلة الدفع المختارة غير متاحة لهذه العملية. اختر وسيلة متاحة وراجع المبلغ قبل الحفظ.',
    en: 'This payment method is unavailable for the action. Select an available method and check the amount before saving.',
  },
  MANAGER_APPROVAL_REQUIRED: {
    ar: 'هذه العملية تحتاج موافقة مدير. تم إيقاف التنفيذ حتى تتم الموافقة.',
    en: 'This action requires manager approval. Execution is paused until approval.',
  },
  APPROVAL_REQUIRED: {
    ar: 'هذه العملية تحتاج موافقة قبل تنفيذها.',
    en: 'This action requires approval before it can be completed.',
  },
  SHIFT_NOT_OPEN: {
    ar: 'لا يوجد شفت مفتوح لهذا المستخدم أو المحطة. افتح الشفت أولًا.',
    en: 'There is no open shift for this user or station. Open a shift first.',
  },
  SHIFT_REQUIRED: {
    ar: 'التحصيل يحتاج وردية مفتوحة في هذا الفرع. افتح وردية أو اطلب من المسؤول فتحها قبل التحصيل.',
    en: 'Collecting payment requires an open shift in this branch. Open a shift or ask an administrator to open one.',
  },
  NO_OPEN_SHIFT: {
    ar: 'لا يوجد شفت مفتوح حاليًا.',
    en: 'There is no open shift right now.',
  },
  SHIFT_ALREADY_CLOSED: {
    ar: 'هذا الشفت مغلق بالفعل ولا يمكن تنفيذ العملية عليه.',
    en: 'This shift is already closed.',
  },
  OPEN_ORDERS_EXIST: {
    ar: 'لا يمكن الإغلاق لأن هناك طلبات مفتوحة. أغلق أو عالج الطلبات أولًا.',
    en: 'Closing is blocked because there are open orders. Resolve them first.',
  },
  SENT_ITEM_APPROVAL_REQUIRED: {
    ar: 'هذا الصنف أُرسل للمطبخ بالفعل، وتعديله يحتاج مسار الموافقة.',
    en: 'This item was already sent to kitchen and changing it requires approval.',
  },
  SENT_ITEM_CHANGE_REQUIRES_VOID: {
    ar: 'هذا الصنف أُرسل للمطبخ بالفعل. استخدم إلغاء الصنف (Void) بدل تعديل الكمية مباشرة.',
    en: 'This item was already sent to kitchen. Use Void instead of changing the sent quantity directly.',
  },
  SENT_ITEM_VOID_INCOMPLETE: {
    ar: 'تعذر إكمال إلغاء الصنف المرسل. حدّث الطلب وحاول مرة أخرى.',
    en: 'The sent-item void could not be completed. Refresh the order and retry.',
  },
  ORDER_OPERATOR_REQUIRED: {
    ar: 'الطلب مسجل على مستخدم آخر، والإجراء الحالي غير مسموح بصلاحياتك على هذا الطلب. استخدم الإجراء المخصص أو اطلب الصلاحية المناسبة.',
    en: 'This order belongs to another operator, and your current permission does not allow this action. Use the dedicated action or request the appropriate permission.',
  },
  SENT_ITEM_NOT_FOUND: {
    ar: 'تعذر العثور على الصنف المرسل داخل الطلب. حدّث الطلب ثم حاول مرة أخرى.',
    en: 'The sent kitchen item could not be found in this order. Refresh and retry.',
  },
  VOID_QUANTITY_EXCEEDS_SENT: {
    ar: 'كمية الإلغاء أكبر من الكمية المتاحة للصنف المرسل.',
    en: 'The void quantity exceeds the available sent quantity.',
  },
  KITCHEN_EVENT_OVERAGE_REPAIR_FAILED: {
    ar: 'تعذر مزامنة سجل إرسال المطبخ مع المخزون. حدّث الطلب وحاول مرة أخرى.',
    en: 'Kitchen dispatch and inventory could not be reconciled. Refresh and retry.',
  },
  ITEM_ALREADY_SENT: {
    ar: 'لا يمكن تنفيذ هذه العملية لأن الصنف أُرسل للمطبخ بالفعل.',
    en: 'This action cannot be completed because the item was already sent to kitchen.',
  },
  REASON_REQUIRED: {
    ar: 'اكتب سبب الإلغاء أو التعديل قبل تنفيذ العملية.',
    en: 'Enter a reason before completing this cancellation or change.',
  },
  SENT_ORDER_CANCEL_REQUIRES_CONTROLLED_VOID: {
    ar: 'الطلب يحتوي أصنافًا أُرسلت للمطبخ. ألغِ الأصناف المرسلة من خلال إلغاء الصنف (Void) أولًا ثم ألغِ الطلب.',
    en: 'This order contains items already sent to kitchen. Void the sent items first, then cancel the order.',
  },
  TARGET_ORDER_OPERATOR_REQUIRED: {
    ar: 'الطلب الموجود على الطاولة الهدف مسجل على مستخدم آخر ولا تسمح صلاحياتك الحالية بتعديله.',
    en: 'The target table order belongs to another operator and your current permissions do not allow changing it.',
  },
  TARGET_ORDER_NOT_FOUND: {
    ar: 'تعذر العثور على الطلب الهدف. حدّث شاشة الطاولات ثم حاول مرة أخرى.',
    en: 'The target order could not be found. Refresh the tables screen and retry.',
  },
  CROSS_BRANCH_ORDER_ITEM_MOVE: {
    ar: 'لا يمكن نقل صنف طلب بين فرعين مختلفين.',
    en: 'An order item cannot be moved between different branches.',
  },
  ORDER_TRANSFER_RPC_REQUIRED: {
    ar: 'يجب تنفيذ نقل الطلب من زر النقل المخصص بدل تعديل المستخدم أو الطاولة مباشرة.',
    en: 'Use the dedicated transfer action instead of changing the order operator or table directly.',
  },
  POS_ADMIN_PERMISSION_REQUIRED: {
    ar: 'هذه العملية تحتاج صلاحية إدارة طلبات المستخدمين الآخرين.',
    en: 'This action requires permission to manage other operators’ POS orders.',
  },
  TRANSACTION_FAILED: {
    ar: 'تعذر تأكيد العملية. افتح السجل وتحقق من حالته قبل إعادة التنفيذ.',
    en: 'The action could not be confirmed. Open the record and check its status before trying again.',
  },
  SAME_TABLE: {
    ar: 'لا يمكن النقل إلى نفس الطاولة الحالية.',
    en: 'The item is already on the selected table.',
  },
  TARGET_TABLE_NOT_FOUND: {
    ar: 'الطاولة الهدف غير موجودة أو لا تتبع الفرع الحالي.',
    en: 'The target table was not found or does not belong to the current branch.',
  },
  ORDER_ITEMS_REQUIRED: {
    ar: 'اختر صنفًا واحدًا على الأقل لنقله.',
    en: 'Select at least one item to transfer.',
  },
  MODIFIER_GROUP_HAS_OPEN_ORDERS: {
    ar: 'لا يمكن تعديل أو حذف مجموعة الإضافات لأنها مستخدمة في طلبات مفتوحة.',
    en: 'This modifier group cannot be changed or deleted while it is used by open orders.',
  },
  ROLE_IN_USE: {
    ar: 'لا يمكن حذف هذا الدور لأنه مستخدم بواسطة مستخدمين حاليين.',
    en: 'This role cannot be deleted because users are currently assigned to it.',
  },
  SYSTEM_ROLE: {
    ar: 'هذا دور أساسي في النظام ولا يمكن حذفه.',
    en: 'This is a system role and cannot be deleted.',
  },
  ORDER_NOT_FOUND: {
    ar: 'تعذر العثور على الطلب. حدّث الشاشة ثم حاول مرة أخرى.',
    en: 'The order could not be found. Refresh and retry.',
  },
  ORDER_NOT_EDITABLE: {
    ar: 'لا يمكن تعديل هذا الطلب في حالته الحالية.',
    en: 'This order cannot be edited in its current state.',
  },
  ORDER_CLOSED: {
    ar: 'هذا الطلب مغلق بالفعل ولا يقبل تعديلات جديدة.',
    en: 'This order is already closed and cannot be changed.',
  },
  TABLE_BUSY: {
    ar: 'الطاولة مستخدمة حاليًا بطلب نشط. افتح الطلب الحالي أو اختر طاولة أخرى.',
    en: 'This table already has an active order. Open it or choose another table.',
  },
  TABLE_NOT_FOUND: {
    ar: 'تعذر العثور على الطاولة. حدّث شاشة الطاولات ثم حاول مرة أخرى.',
    en: 'The table could not be found. Refresh the tables screen and retry.',
  },
  BRANCH_REQUIRED: {
    ar: 'اختر الفرع أولًا ثم أعد المحاولة.',
    en: 'Select a branch first, then retry.',
  },
  BRANCH_MISMATCH: {
    ar: 'البيانات المحددة لا تتبع الفرع الحالي.',
    en: 'The selected data does not belong to the current branch.',
  },
  TABLE_BRANCH_MISMATCH: {
    ar: 'الطاولة المحددة لا تتبع الفرع الحالي.',
    en: 'The selected table does not belong to the current branch.',
  },
  NO_SENT_ITEMS_TO_SETTLE: {
    ar: 'لا توجد أصناف مرسلة للمطبخ جاهزة للتحصيل في هذا الطلب.',
    en: 'There are no sent kitchen items ready to settle on this order.',
  },
  EMPTY_CART: {
    ar: 'الطلب فارغ. أضف صنفًا واحدًا على الأقل قبل المتابعة.',
    en: 'The order is empty. Add at least one item before continuing.',
  },
  INVALID_PRODUCT: {
    ar: 'المنتج المحدد غير صالح أو لم يعد متاحًا.',
    en: 'The selected product is invalid or no longer available.',
  },
  INVALID_QUANTITY: {
    ar: 'الكمية المدخلة غير صحيحة. أدخل كمية أكبر من صفر.',
    en: 'The quantity is invalid. Enter a quantity greater than zero.',
  },
  PRODUCT_NOT_IN_BRANCH: {
    ar: 'هذا المنتج غير متاح في الفرع الحالي.',
    en: 'This product is not available in the current branch.',
  },
  RAW_MATERIAL_NOT_IN_BRANCH: {
    ar: 'إحدى خامات الوصفة غير مضافة إلى الفرع الحالي.',
    en: 'A recipe raw material is not assigned to the current branch.',
  },
  WAREHOUSE_NOT_IN_BRANCH: {
    ar: 'المستودع المحدد لا يتبع الفرع الحالي.',
    en: 'The selected warehouse does not belong to the current branch.',
  },
  DELIVERY_FEE_REQUIRED: {
    ar: 'سجّل رسوم التوصيل أولًا. أدخل 0 إذا كان التوصيل مجانيًا.',
    en: 'Save the delivery fee first. Enter 0 if delivery is free.',
  },
  FULL_PAYMENT_REQUIRED_FOR_SENT_ITEMS: {
    ar: 'الأصناف المرسلة للمطبخ تحتاج سداد قيمتها بالكامل قبل إكمال الطلب.',
    en: 'Sent kitchen items must be fully paid before completing the order.',
  },
  COMPLETION_REQUIRES_PAYMENT: {
    ar: 'لا يمكن إكمال الطلب قبل تسجيل الدفع المطلوب.',
    en: 'The order cannot be completed until the required payment is recorded.',
  },
  SAME_OPERATOR: {
    ar: 'المستخدم الهدف هو نفس المستخدم الحالي للطلب.',
    en: 'The target operator is already assigned to this order.',
  },
  SOURCE_OPERATOR_NOT_IN_BRANCH: {
    ar: 'مستخدم الطلب الحالي غير تابع للفرع المحدد.',
    en: 'The current order operator is not assigned to the selected branch.',
  },
  TARGET_USER_NOT_IN_BRANCH: {
    ar: 'المستخدم الهدف غير تابع للفرع المحدد.',
    en: 'The target user is not assigned to the selected branch.',
  },
  TARGET_USER_NOT_BRANCH_CAPTAIN: {
    ar: 'المستخدم الهدف غير مسموح له باستلام طلبات هذا الفرع.',
    en: 'The target user is not allowed to receive orders for this branch.',
  },
  INVALID_PAYLOAD: {
    ar: 'بيانات العملية غير مكتملة أو غير صحيحة. حدّث الشاشة ثم حاول مرة أخرى.',
    en: 'The action data is incomplete or invalid. Refresh and retry.',
  },
  IDEMPOTENCY_KEY_REQUIRED: {
    ar: 'تعذر تأكيد العملية بأمان. أعد المحاولة من الشاشة الحالية.',
    en: 'The action could not be safely confirmed. Retry from the current screen.',
  },
  POS_KDS_VIEW_REQUIRED: {
    ar: 'تحتاج صلاحية عرض شاشة المطبخ لرؤية هذه الصفحة.',
    en: 'You need kitchen display view permission to access this page.',
  },
  POS_KDS_UPDATE_REQUIRED: {
    ar: 'تحتاج صلاحية تحديث حالة المطبخ لتنفيذ هذا الإجراء.',
    en: 'You need kitchen status update permission for this action.',
  },
};

function currentLanguage(): ErrorLanguage {
  if (typeof document !== 'undefined' && document.documentElement.lang?.toLowerCase().startsWith('en')) return 'en';
  return 'ar';
}

function extractMessages(input: unknown): string[] {
  if (typeof input === 'string') return [input.trim()].filter(Boolean);
  if (!input || typeof input !== 'object') return [];

  const obj = input as Record<string, unknown>;
  const fields = ['error', 'code', 'message', 'detail', 'details'];
  const values = fields.flatMap(key => {
    const value = obj[key];
    return typeof value === 'string' && value.trim() ? [value.trim()] : [];
  });
  if (typeof obj.permission === 'string' && values.includes('PERMISSION_DENIED')) {
    values.unshift(`PERMISSION_DENIED:${obj.permission.trim()}`);
  }
  return values;
}

const unconfirmedMessage = {
  ar: 'تعذر تأكيد حالة العملية. افتح السجل وتحقق من حالته قبل تكرارها. لو الحالة لسه غير واضحة، ابعت للدعم اسم الشاشة والعملية ووقت المحاولة.',
  en: 'The action status could not be confirmed. Open the record and check its status before repeating it. If you are still unsure, send support the screen, action and time.',
};

function permissionLabel(code: string, lang: ErrorLanguage): string {
  return permissionLabels[code]?.[lang] || code;
}

function mappedCode(values: string[]): string | undefined {
  const codes = values.flatMap(value => value.toUpperCase().match(/\b[A-Z][A-Z0-9_]{2,}\b/g) ?? []);
  // An explicit cause takes precedence over a generic transaction wrapper.
  return codes.find(code => code !== 'TRANSACTION_FAILED' && Object.prototype.hasOwnProperty.call(messages, code))
    ?? codes.find(code => code === 'TRANSACTION_FAILED');
}

function looksTechnical(text: string): boolean {
  const lower = text.toLowerCase();
  return TECHNICAL_MARKERS.some((marker) => lower.includes(marker))
    || /\b(?:SQLSTATE|PGRST|PostgREST|PostgreSQL)\b/i.test(text)
    || /\b(?:23505|23503|23514|42501|42P01|42703)\b/i.test(text)
    || /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/.test(text)
    || /\b[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\b/i.test(text)
    || /\b(?:SELECT|INSERT INTO|UPDATE|DELETE FROM)\b.*(?:\bFROM\b|\bSET\b|\bWHERE\b|\bVALUES\b)/.test(text);
}

export function userFacingErrorMessage(input: unknown, lang: ErrorLanguage = currentLanguage()): string {
  const values = extractMessages(input);
  if (values.length === 0) return unconfirmedMessage[lang];
  const text = values.join('\n');

  const assignPermission = text.match(/cannot assign role containing permission\s+([a-z0-9_.-]+)/i);
  if (assignPermission) {
    const permission = assignPermission[1];
    return lang === 'ar'
      ? `لا يمكنك تعيين هذا الدور لأنه يحتوي على صلاحية لا تملكها: ${permissionLabel(permission, lang)} (${permission}). اطلب إضافة الصلاحية لك أو اختر دورًا بصلاحيات ضمن نطاقك.`
      : `You cannot assign this role because it contains a permission you do not have: ${permissionLabel(permission, lang)} (${permission}). Ask for that permission or choose a role within your permissions.`;
  }

  const requiredPermission = text.match(/PERMISSION_DENIED:\s*([a-z0-9_.-]+)/i)
    || text.match(/permission\s+([a-z0-9_.-]+)\s+required/i);
  if (requiredPermission && requiredPermission[1].includes('.')) {
    const permission = requiredPermission[1];
    return lang === 'ar'
      ? `تحتاج صلاحية «${permissionLabel(permission, lang)}». اطلب من مسؤول الفرع مراجعة صلاحيات حسابك.`
      : `You need the “${permissionLabel(permission, lang)}” permission. Ask your branch administrator to review your account.`;
  }

  const code = mappedCode(values);
  if (code && code !== 'TRANSACTION_FAILED') return messages[code][lang];

  if (/row-level security|violates.*policy|42501/i.test(text)) {
    return lang === 'ar'
      ? 'حسابك لا يستطيع الوصول للبيانات دي. تأكد إنك في الفرع الصحيح أو اطلب من مسؤول الفرع مراجعة الصلاحيات.'
      : 'Your account cannot access this data. Confirm the selected branch or ask your branch administrator to review access.';
  }
  if (/duplicate key|23505|already exists/i.test(text)) {
    return lang === 'ar'
      ? 'يوجد سجل بنفس البيانات بالفعل. راجع الاسم أو الكود أو الرقم ثم حاول مرة أخرى.'
      : 'A record with the same identifying data already exists. Check the name, code, or number and retry.';
  }
  if (/foreign key|23503|still referenced|is referenced by/i.test(text)) {
    return lang === 'ar'
      ? 'لا يمكن تنفيذ العملية لأن هذا السجل مرتبط ببيانات أخرى مستخدمة في النظام.'
      : 'This action cannot be completed because the record is linked to other data in the system.';
  }
  if (/check constraint|23514/i.test(text)) {
    return lang === 'ar'
      ? 'إحدى القيم المدخلة غير مسموح بها. راجع البيانات المطلوبة ثم حاول مرة أخرى.'
      : 'One of the entered values is not allowed. Review the required data and retry.';
  }
  if (/failed to fetch|fetch failed|networkerror|network request failed|connection/i.test(text)) {
    return lang === 'ar'
      ? 'انقطع الاتصال أثناء العملية. تحقق من الإنترنت وافتح السجل لمعرفة حالته قبل التكرار.'
      : 'The connection was interrupted. Check the connection and verify the record status before repeating the action.';
  }
  if (/jwt.*expired|token.*expired|session.*expired/i.test(text)) {
    return lang === 'ar'
      ? 'انتهت جلسة الدخول. سجّل الدخول مرة أخرى ثم أعد المحاولة.'
      : 'Your session has expired. Sign in again and retry.';
  }
  if (/timeout|timed out/i.test(text)) {
    return lang === 'ar'
      ? 'الخادم ما ردش في الوقت المتوقع. افتح السجل وتحقق من حالته قبل تكرار العملية.'
      : 'The server did not respond in time. Check the record status before repeating the action.';
  }
  if (/invalid input syntax|invalid uuid|malformed/i.test(text)) {
    return lang === 'ar'
      ? 'إحدى القيم المدخلة غير صحيحة. راجع البيانات ثم حاول مرة أخرى.'
      : 'One of the entered values is invalid. Review the data and retry.';
  }
  if (/relation .* does not exist|column .* does not exist|schema cache|42p01|42703|42883|PGRST20[0245]/i.test(text)) {
    return lang === 'ar'
      ? 'فيه عدم توافق بين الصفحة والخدمة. حدّث الصفحة، ولو الرسالة رجعت ابعت للدعم اسم الشاشة والعملية ووقت المحاولة.'
      : 'This page and its service are out of sync. Reload the page. If this recurs, send support the screen, action and time.';
  }

  if (code) return messages[code][lang];

  // Keep messages already written for users. Never display unrecognized server details.
  const plain = values.length === 1 && values[0] !== '[object Object]' ? values[0] : '';
  if (!plain) return unconfirmedMessage[lang];
  if (!looksTechnical(plain) &&
      (ARABIC_RE.test(plain) || (plain.length <= 220 && lang === 'en' && typeof input === 'string'))) return plain;
  return unconfirmedMessage[lang];
}
