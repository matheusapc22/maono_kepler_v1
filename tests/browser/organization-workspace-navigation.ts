import type {Page} from '@playwright/test';

export async function openOrganizationSection(page: Page, label: string) {
  const navigation = page.getByRole('navigation', {name: 'Gestão da organização'});
  const select = navigation.getByRole('combobox', {name: 'Seção da organização'});
  // Both controls represent the same section at their respective viewport sizes.
  await navigation.waitFor();
  if (await select.isVisible()) await select.selectOption({label});
  else await navigation.getByRole('button', {name: label, exact: true}).click();
}
