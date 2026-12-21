/**
 * Staff permissions: which parts of the admin dashboard a staff member (role
 * ADMIN) may use. SUPER_ADMIN, and admins created before staff roles existed
 * (no staffPermissions saved), keep full access.
 */
export const STAFF_SECTIONS = {
  jobs: 'Jobs and quotes',
  bookings: 'Bookings and recurring plans',
  payouts: 'Payouts and withdrawals',
  finance: 'Finance reports',
  support: 'Support cases and enquiries',
  people: 'People and workers',
  growth: 'Referrals and rewards',
  catalog: 'Categories, services and reviews',
  settings: 'Fees and platform settings',
} as const;

export type StaffSection = keyof typeof STAFF_SECTIONS;
export const STAFF_SECTION_KEYS = Object.keys(STAFF_SECTIONS) as StaffSection[];

/**
 * Admin API prefixes (after /api/v1) and the section that owns them. The most
 * specific prefix wins. Prefixes not listed need no section.
 */
const PREFIX_SECTIONS: Array<[string, StaffSection]> = [
  ['/booking/admin/financial-overview', 'finance'],
  ['/bookings/admin/financial-overview', 'finance'],
  ['/booking', 'bookings'],
  ['/bookings', 'bookings'],
  ['/recurring', 'bookings'],
  ['/job', 'jobs'],
  ['/jobs', 'jobs'],
  ['/quotation', 'jobs'],
  ['/quotations', 'jobs'],
  ['/wallet', 'payouts'],
  ['/assistant/tickets', 'support'],
  ['/chat/admin', 'support'],
  ['/inquiry', 'support'],
  ['/user', 'people'],
  ['/contact-blocks', 'people'],
  ['/artisan-profile', 'people'],
  ['/artisan-profiles', 'people'],
  ['/artisan-service', 'people'],
  ['/artisan-services', 'people'],
  ['/referral', 'growth'],
  ['/rewards', 'growth'],
  ['/category', 'catalog'],
  ['/categories', 'catalog'],
  ['/service', 'catalog'],
  ['/services', 'catalog'],
  ['/service-category', 'catalog'],
  ['/review', 'catalog'],
  ['/reviews', 'catalog'],
  ['/settings', 'settings'],
].sort((a, b) => b[0].length - a[0].length) as Array<[string, StaffSection]>;

/** The section an admin API path belongs to, e.g. "/api/v1/wallet/withdrawals" -> payouts. */
export const sectionForPath = (fullPath: string): StaffSection | null => {
  const path = fullPath.replace(/^\/api\/v\d+/, '').split('?')[0];
  for (const [prefix, section] of PREFIX_SECTIONS) {
    if (path === prefix || path.startsWith(`${prefix}/`)) return section;
  }
  return null;
};
