export const serviceProviderCollection = 'infraServiceProviders';
export const serviceProviderResource = 'infraBook.serviceProviders';
export const serviceProviderFields = [
  'id',
  'name',
  'website',
  'notes',
  'updatedAt',
] as const;
export const serviceProviderUpdateFields = [
  'name',
  'website',
  'notes',
  'updatedAt',
] as const;
