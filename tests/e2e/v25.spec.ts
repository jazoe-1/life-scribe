import { expect, test, type Page } from '@playwright/test';

async function signInEnglish(page: Page) {
  await page.goto('/');
  const switchToEnglish = page.getByRole('button', { name: 'Switch to English', exact: true });
  if (await switchToEnglish.isVisible()) await switchToEnglish.click();
  await page.getByPlaceholder('you@example.com').fill('v25-e2e@example.com');
  await page.getByPlaceholder('At least 4 characters').fill('e2e-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(nav(page, 'Write')).toBeVisible();
}

function nav(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true }).or(page.getByRole('tab', { name, exact: true }));
}

test.describe('v2.5 workspace @v25', () => {
  test('uses the three-destination shell and keeps the AI plan read-only @v25', async ({ page }) => {
    await signInEnglish(page);

    await expect(nav(page, 'Write')).toBeVisible();
    await expect(nav(page, 'Work')).toBeVisible();
    await expect(nav(page, 'Me')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Community', exact: true })).toHaveCount(0);

    await nav(page, 'Work').click();
    await expect(page.getByTestId('ai-plan-card')).toBeVisible();
    await expect(page.getByText('AI plan', { exact: true })).toBeVisible();
    await expect(page.getByText('No next step yet.', { exact: true })).toBeVisible();
    await expect(page.getByRole('textbox', { name: /goal/i })).toHaveCount(0);
  });

  test('persists the light page-turn preference from Me @v25', async ({ page }) => {
    await signInEnglish(page);
    await nav(page, 'Me').click();

    const motion = page.locator('input[role="switch"][aria-label="Light page turn"]');
    await expect(motion).toBeChecked();
    await motion.uncheck();
    await expect(motion).not.toBeChecked();
    await page.reload();
    await nav(page, 'Me').click();
    await expect(page.locator('input[role="switch"][aria-label="Light page turn"]')).not.toBeChecked();
  });

  test('keeps v2.5 material input bounded to a story or section action @v25', async ({ page }) => {
    await signInEnglish(page);
    await expect(page.getByTestId('material-composer')).toBeVisible();
    await expect(page.getByRole('textbox', { name: /goal/i })).toHaveCount(0);
    await page.getByLabel('What happened today', { exact: true }).fill('A quiet walk by the river.');
    await expect(page.getByRole('button', { name: 'Write story', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Write chapter', exact: true })).toHaveCount(0);
  });
});
