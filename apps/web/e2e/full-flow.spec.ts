import { expect, type Browser, test } from '@playwright/test';
import { newOffice, prisma, userWithSession } from './seed';

test.afterAll(() => prisma.$disconnect());

async function as(browser: Browser, cookie: Awaited<ReturnType<typeof userWithSession>>['cookie']) {
  const ctx = await browser.newContext();
  await ctx.addCookies([cookie]);
  return ctx.newPage();
}

/** The whole sale through the screens only: request → quote → authorization → send → won. */
test('full flow: login, quote, authorize, send and win', async ({ browser, page }) => {
  // Login: anonymous people land on the Google button (the Google exchange itself is covered by API tests).
  await page.goto('/inicio');
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('link', { name: 'Entrar con Google' })).toHaveAttribute(
    'href',
    '/api/v1/auth/google/login',
  );

  const office = await newOffice();
  const advisor = await userWithSession(office.id, 'ADVISOR', 'Ana Vende');
  const admin = await userWithSession(office.id, 'OFFICE_ADMIN', 'Carlos Coordina');
  const quoter = await userWithSession(office.id, 'QUOTER', 'Quique Cotiza');
  const approver = await userWithSession(office.id, 'APPROVER', 'Aurora Autoriza');

  // 1. Advisor captures and submits the request.
  const adv = await as(browser, advisor.cookie);
  await adv.goto('/solicitudes/nueva');
  await adv.getByLabel('Oficina solicitante *').selectOption({ label: office.name });
  await adv.getByLabel('Nombre del grupo *').fill('Flujo completo Madrid 2027');
  await adv.getByLabel('Ciudad destino *').fill('Madrid');
  await adv.getByLabel('País destino *').selectOption('ES');
  await adv.getByLabel('Fecha de salida *').fill('2027-06-01');
  await adv.getByLabel('Fecha de regreso *').fill('2027-06-10');
  await adv.getByLabel('Alumnos *').fill('10');
  await adv.getByRole('tab', { name: /Confirmación/ }).click();
  await adv.getByRole('button', { name: /Registrar solicitud/ }).click();
  await expect(adv.locator('.badge')).toHaveText('Por asignar');
  const requestUrl = adv.url();

  // 2. Coordinator assigns the quoter.
  const adm = await as(browser, admin.cookie);
  await adm.goto(requestUrl);
  await adm
    .getByRole('combobox', { name: 'Cotizador', exact: true })
    .selectOption({ label: 'Quique Cotiza' });
  await adm.getByRole('button', { name: 'Asignar' }).click();
  await expect(adm.locator('.badge')).toHaveText('En cotización');

  // 3. Quoter builds the scenario and sends it to authorization.
  const quo = await as(browser, quoter.cookie);
  await quo.goto(requestUrl);
  await quo.getByLabel('Nombre del escenario').fill('Opción 1');
  await quo.getByLabel('Moneda de venta').selectOption('EUR');
  await quo.getByRole('button', { name: 'Crear escenario' }).click();
  await expect(quo).toHaveURL(/\/cotizaciones\//); // a new scenario opens its sheet
  await quo.getByLabel('Costo 1', { exact: true }).fill('4100');
  await quo.getByLabel('% Comisión (sobre el precio final)').fill('18');
  await quo.getByLabel('Vigencia', { exact: true }).fill('2027-01-31');
  await quo.getByRole('button', { name: 'Guardar y calcular' }).click();
  const bar = quo.getByRole('region', { name: 'Totales del viaje' });
  await expect(bar).toContainText('Guardado');
  await expect(bar).toContainText('5,000.00');
  await quo.getByRole('button', { name: 'Enviar a autorización' }).click();
  await expect(quo.locator('.badge')).toHaveText('En revisión');
  const quoteUrl = quo.url();

  // 4. Approver authorizes.
  const apr = await as(browser, approver.cookie);
  await apr.goto(quoteUrl);
  await apr.getByRole('button', { name: 'Aprobar', exact: true }).click();
  await expect(apr).toHaveURL(/\/solicitudes\//);
  await expect(apr.getByText('✓ Cotización aprobada')).toBeVisible();

  // 5. Will (2026-12-01): the advisor who requested it accepts it from Inicio before it goes out.
  await quo.reload();
  await expect(quo.getByRole('button', { name: '🔒 Enviar al colegio' })).toBeDisabled();
  await expect(quo.getByRole('status', { name: 'Estado de autorización' })).toContainText(
    'Esperando aceptación de Ana Vende',
  );
  await quo.locator('.quote-head').screenshot({ path: 'test-results/aceptacion-cotizador.png' });
  await adv.goto('/inicio');
  await adv
    .getByRole('link', { name: /Por aceptar/ })
    .first()
    .click();
  await expect(adv).toHaveURL(/\/propuesta$/);
  await adv
    .getByRole('status', { name: 'Aceptación' })
    .screenshot({ path: 'test-results/aceptacion-solicitante.png' });
  await adv.getByRole('button', { name: '✓ Aceptar' }).click();
  await expect(adv.getByRole('status', { name: 'Aceptación' })).toContainText('Ya la aceptaste');

  // 6. Quoter records the send.
  await quo.reload();
  await expect(quo.getByRole('status', { name: 'Estado de autorización' })).toContainText(
    'Aceptó · Ana Vende',
  );
  await quo.getByRole('button', { name: 'Solo registrar el envío' }).click();
  await quo.getByLabel('Enviada a').fill('direccion@colegio.example');
  await quo.getByLabel('Medio').selectOption({ label: 'Correo' });
  await quo.getByRole('button', { name: 'Registrar envío al cliente' }).click();
  await expect(quo.locator('.badge')).toHaveText('Enviada');

  // 7. The school says yes.
  await quo.goto(requestUrl);
  await expect(quo.getByText('Cotización enviada', { exact: true })).toBeVisible();
  await expect(quo.getByLabel('Propuesta vendida')).toHaveValue(/.+/);
  await quo.getByRole('button', { name: 'Vendida' }).click();
  await expect(quo.locator('.badge')).toHaveText('Vendida');
  // The quote card on top follows the request's status.
  await expect(quo.getByText('✓ Propuesta vendida')).toBeVisible();

  // The advisor sees it closed as won.
  await adv.goto(requestUrl);
  await expect(adv.locator('.badge')).toHaveText('Vendida');
});
