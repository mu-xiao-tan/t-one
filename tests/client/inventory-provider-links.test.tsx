import { TestI18nProvider, createTestI18nRuntime } from '@nocobase/i18n/testing';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { expect, it } from 'vitest';
import enUS from '../../client/locales/en-US.js';
import { InventoryInput } from '../../client/pages/inventory/form-fields.js';
import { fieldError, fieldValue, readFilters, resetFilters } from '../../client/pages/inventory/model.js';
import { ProviderCountLink, ProviderLogo } from '../../client/pages/inventory/provider-links.js';
import { inventory } from '../../shared/inventory.js';
import { providerThumbnail } from '../fixtures/provider-logo.js';

const record = { id: 'ab8aacaa-4a5d-4893-8910-bbcae26c590b', name: 'Harbor Hosting' };

it('only requests a readable HTTPS logo and removes a failed image without a link', () => {
  const initial = 'https://cdn.example.test/logo.svg';
  const { container, rerender } = render(<ProviderLogo record={{ ...record, logoUrl: initial }} />);
  const image = container.querySelector('img');
  expect(image).toHaveAttribute('src', initial);
  expect(image).toHaveAttribute('referrerpolicy', 'no-referrer');
  expect(image).toHaveAttribute('alt', '');
  if (!image) throw new Error('Expected a logo image');
  fireEvent.error(image);
  expect(container.querySelector('img, a')).toBeNull();

  const replacement = 'https://cdn.example.test/replacement.svg';
  rerender(<ProviderLogo record={{ ...record, logoUrl: replacement }} />);
  expect(container.querySelector('img')).toHaveAttribute('src', replacement);
  rerender(<ProviderLogo record={{ ...record, logoUrl: providerThumbnail }} />);
  expect(container.querySelector('img')).toHaveAttribute('src', providerThumbnail);
  rerender(<ProviderLogo record={{ ...record, logoUrl: 'data:image/svg+xml,<svg />' }} />);
  expect(container.querySelector('img, a')).toBeNull();
  rerender(<ProviderLogo record={{ ...record, logoUrl: 'http://cdn.example.test/replacement.svg' }} />);
  expect(container.querySelector('img, a')).toBeNull();
  rerender(<ProviderLogo record={record} />);
  expect(container.querySelector('img, a')).toBeNull();
});

it('links an authorized zero count at the deployment base path without linking unavailable counts', async () => {
  const runtime = await createTestI18nRuntime({ application: { namespace: 't-one', resources: enUS } });
  const scoped = { ...record, relatedCounts: { domains: 0 } };
  render(
    <TestI18nProvider runtime={runtime}>
      <MemoryRouter basename='/book' initialEntries={['/book/service-providers']}>
        <ProviderCountLink record={scoped} kind='domains' />
        <ProviderCountLink record={scoped} kind='servers' />
      </MemoryRouter>
    </TestI18nProvider>,
  );
  const link = screen.getByRole('link', { name: 'Harbor Hosting: 0 domains' });
  expect(link).toHaveTextContent('0');
  expect(link).toHaveAttribute('href', `/book/domains?providerId=${record.id}`);
  expect(screen.getAllByRole('link')).toEqual([link]);
  expect(screen.getByText('—')).toBeVisible();
  expect(readFilters('domains', new URLSearchParams(`providerId=${record.id}`))).toEqual({ q: '', providerId: record.id });
  expect(resetFilters('domains')).toHaveProperty('providerId', undefined);
});

it('validates the logo in the shared field editor while retaining standard clearing', () => {
  const field = inventory.providers.fields.find(({ key }) => key === 'logoUrl');
  if (!field) throw new Error('Expected the provider logo field');
  expect(fieldError('providers', field, 'http://cdn.example.test/logo.svg')).toEqual({ key: 'invalidHttpsUrl' });
  expect(fieldError('providers', field, ' https://cdn.example.test/logo.svg ')).toBeUndefined();
  expect(fieldError('providers', field, providerThumbnail)).toBeUndefined();
  expect(fieldValue(field, providerThumbnail)).toBe(providerThumbnail);
  expect(fieldError('providers', field, '')).toBeUndefined();
  expect(fieldValue(field, ' ')).toBeNull();
});

it('keeps uploaded bytes out of the HTTPS field and allows replacing the draft with a URL', async () => {
  const runtime = await createTestI18nRuntime({ application: { namespace: 't-one', resources: enUS } });
  const field = inventory.providers.fields.find(({ key }) => key === 'logoUrl');
  if (!field) throw new Error('Expected the provider logo field');
  function Editor({ logoField }: { readonly logoField: typeof inventory.providers.fields[number] }) {
    const [value, setValue] = useState(providerThumbnail);
    const [cropping, setCropping] = useState(false);
    return <section aria-busy={cropping}><InventoryInput kind='providers' field={logoField} value={value} onChange={(value) => setValue(String(value))} onLogoCropChange={setCropping} /></section>;
  }
  render(<TestI18nProvider runtime={runtime}><Editor logoField={field} /></TestI18nProvider>);
  const url = screen.getByRole('textbox', { name: 'Logo URL' });
  expect(url).toHaveValue('');
  expect(screen.getByRole('img', { name: 'Logo preview' })).toHaveAttribute('src', providerThumbnail);
  expect(screen.getByRole('button', { name: 'Replace logo image' })).toBeEnabled();

  const replacement = 'https://cdn.example.test/replacement.svg';
  fireEvent.focus(url);
  fireEvent.change(url, { target: { value: replacement } });
  expect(url).toHaveValue(replacement);
  expect(screen.queryByRole('img', { name: 'Logo preview' })).toBeNull();
  fireEvent.blur(url);
  expect(screen.getByRole('img', { name: 'Logo preview' })).toHaveAttribute('src', replacement);
  fireEvent.click(screen.getByRole('button', { name: 'Remove logo' }));
  expect(url).toHaveValue('');
  expect(screen.queryByRole('img', { name: 'Logo preview' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Choose logo image' })).toHaveFocus();
});
