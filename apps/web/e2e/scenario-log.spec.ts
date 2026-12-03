import { expect, test } from '@playwright/test';
import { newOffice, prisma, userWithSession } from './seed';

test.afterAll(() => prisma.$disconnect());

// Will, 2026-12-03 (option A): the log beside the scenarios, filterable by scenario, with a comment box.
test('the Escenarios tab shows the log beside the comparison', async ({ browser }) => {
  const office = await newOffice();
  const advisor = await userWithSession(office.id, 'ADVISOR', 'Ana');
  const quoter = await userWithSession(office.id, 'QUOTER', 'Quique');
  const req = await prisma.travelRequest.create({
    data: {
      folio: `EE-2027-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
      officeId: office.id,
      requesterId: advisor.user.id,
      assigneeId: quoter.user.id,
      status: 'QUOTING',
      groupName: 'Milán 2027',
      city: 'Milán',
      countryCode: 'IT',
      departureDate: new Date('2027-07-03'),
      returnDate: new Date('2027-07-17'),
      participants: 20,
      staff: 0,
      chaperones: 2,
    },
  });
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: 2 });
  await ctx.addCookies([quoter.cookie]);
  const page = await ctx.newPage();
  await page.goto(`/solicitudes/${req.id}`);
  await page.getByLabel('Nombre del escenario').fill('Opcion 1');
  await page.getByRole('button', { name: 'Crear escenario' }).click();
  await expect(page).toHaveURL(/\/cotizaciones\//);
  await page.goto(`/solicitudes/${req.id}`);
  page.once('dialog', (d) => d.accept('Opcion 2'));
  await page.getByRole('button', { name: 'Duplicar' }).first().click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Opcion 2 · v1');
  await page.goto(`/solicitudes/${req.id}`);

  const log = page.getByRole('complementary', { name: /Bitácora/ });
  await expect(log.getByRole('listitem').first()).toBeVisible();
  await log.getByPlaceholder('Escribe un comentario…').fill('El colegio pide una opción sin chaperones.');
  await log.getByRole('button', { name: 'Comentar' }).click();
  await expect(log.getByText('El colegio pide una opción sin chaperones.')).toBeVisible();
  await page.screenshot({
    path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/app-escenarios.png` : undefined,
  });

  // Filtering by a scenario leaves only its own moves; the request's comment goes away.
  await log.getByRole('button', { name: 'Opcion 2', exact: true }).click();
  await expect(log.getByText('El colegio pide una opción sin chaperones.')).toHaveCount(0);
  await expect(log.getByRole('listitem').first()).toContainText('Opcion 2');
  await log.getByRole('link', { name: 'Ver completa →' }).click();
  await expect(page.getByRole('tab', { name: /Bitácora/ })).toHaveAttribute('aria-selected', 'true');
  await expect(
    page.getByRole('tabpanel').getByText('El colegio pide una opción sin chaperones.'),
  ).toBeVisible();
});
