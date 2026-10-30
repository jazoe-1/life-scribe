import type { Page } from '@playwright/test';

/** Open settings through the v1.8 four-tab shell on every viewport. */
export async function openSettings(page: Page) {
  await page.getByRole('button', { name: '我的', exact: true }).click();
  await page.getByRole('button', { name: '打开偏好设置', exact: true }).click();
}

/** The material basket is a secondary destination from 我的 on mobile/web. */
export async function openBasket(page: Page) {
  await page.getByRole('button', { name: '我的', exact: true }).click();
  await page.getByRole('button', { name: '打开素材篓', exact: true }).click();
}
