import { expect, test } from '@playwright/test';
import { newOffice, prisma, userWithSession } from './seed';

test.afterAll(() => prisma.$disconnect());

test('quoter builds Finance sheet "Opción 1" and duplicates it', async ({ browser }) => {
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
      groupName: 'Italia Spring Break 2027',
      city: 'Roma',
      countryCode: 'IT',
      departureDate: new Date('2027-03-19'),
      returnDate: new Date('2027-04-04'),
      participants: 10,
      staff: 2,
      specifications: { accommodation: 'Hotel 3 estrellas' },
    },
  });

  const ctx = await browser.newContext();
  await ctx.addCookies([quoter.cookie]);
  const page = await ctx.newPage();
  await page.goto(`/solicitudes/${req.id}`);
  await page.getByLabel('Nombre del escenario').fill('Opción 1');
  await page.getByLabel('Moneda de venta').selectOption('EUR');
  await page.getByRole('button', { name: 'Crear escenario' }).click();
  await expect(page).toHaveURL(/\/cotizaciones\//); // a new scenario opens its sheet
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Opción 1 · v1');

  // The scenario starts with the EE sheet's base concepts; fill Finance's "Opción 1" costs.
  await expect(page.getByLabel('Concepto 1', { exact: true })).toHaveValue('Precio neto');
  // Each block of concepts is its own tab (Will, 2026-11-10).
  const costs: [string, number, string, string][] = [
    ['Conceptos por estudiante', 1, 'Precio neto', '3900'],
    ['Conceptos por estudiante', 4, 'Kit EE', '50'],
    ['Conceptos por estudiante', 6, 'Promoción', '20'],
    ['Conceptos por estudiante', 7, 'Costo envío de kits', '10'],
    ['Conceptos por estudiante', 8, 'Operación', '40'],
    ['Chaperones EE', 14, 'Gastos por día', '50'],
    ['Fondo de emergencia', 18, 'Fondo de emergencia', '150'],
  ];
  for (const [block, i, name, cost] of costs) {
    await page.getByRole('tab', { name: block }).click();
    await expect(page.getByLabel(`Concepto ${i}`, { exact: true })).toHaveValue(name);
    await page.getByLabel(`Costo ${i}`, { exact: true }).fill(cost);
  }
  // The chaperone's kit copies the student's "Kit EE" and is locked (Will, 2026-11-06).
  await page.getByRole('tab', { name: 'Chaperones EE' }).click();
  await expect(page.getByLabel('Concepto 1', { exact: true })).toBeHidden();
  await expect(page.getByLabel('Costo 17', { exact: true })).toHaveValue('50');
  await expect(page.getByLabel('Costo 17', { exact: true })).toBeDisabled();
  // Allowances start at the trip's days: return − departure + 1.
  await expect(page.getByLabel('Cantidad 14', { exact: true })).toHaveValue('17');
  await expect(page.getByText('este viaje: 17')).toBeVisible();
  await page.getByLabel('% Comisión (sobre el precio final)').fill('18');
  await page.getByLabel('Tipo de cambio a MXN (aproximado)').fill('20.39');
  // Totals update while typing, with the server's formulas, before anything is saved.
  const bar = page.getByRole('region', { name: 'Totales del viaje' });
  await expect(bar).toContainText('5,141.00');
  await expect(bar).toContainText('104,825.00 MXN');
  await expect(bar).toContainText('Cambios sin guardar');
  await page.getByRole('button', { name: 'Guardar y calcular' }).click();
  await expect(bar).toContainText('Guardado');
  // 4020 + (17 × 50 + 50) × 2 ÷ 10 + 150 ÷ 10 = 4215 → 4215 / 0.82 = 5140.24 → 5141
  // Cotización holds the inputs and, under them, the saved sheet.
  const sheetTab = page.getByRole('tab', { name: 'Cotización' });
  await expect(sheetTab).toHaveAttribute('aria-selected', 'true');
  const finalPrice = page.getByRole('row', { name: /PRECIO FINAL/ });
  await expect(finalPrice).toContainText('5,141.00');
  await expect(page.getByRole('row', { name: /Gastos del líder/ })).toContainText('195.00');
  await expect(page.getByRole('cell', { name: '104,825.00 MXN' })).toBeVisible();

  // Typing the final price derives the %.
  await page.getByLabel('Precio final por estudiante').fill('5200');
  await page.getByRole('button', { name: 'Guardar y calcular' }).click();
  await expect(page.getByLabel('% Comisión (sobre el precio final)')).toHaveValue('18.9423');
  await expect(finalPrice).toContainText('5,200.00');

  // Proposal extras: 15% registration + 6 monthly payments, free places, itinerary, exclusions.
  await page.getByLabel('1 gratuidad por cada (estudiantes)').fill('5');
  await expect(page.getByText('2 gratuidades', { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Plan de pagos' }).click();
  await page.getByLabel('Ofrecer plan de pagos').check();
  await page.getByLabel('Tipo de inscripción').selectOption('rate');
  // 1-15 picker and the live table, before saving: 15% of 5200 then six installments.
  await page.getByRole('button', { name: '6 pagos' }).click();
  const livePlan = page.getByRole('table', { name: 'Plan de pagos en vivo' });
  await expect(livePlan.getByRole('row', { name: /Inscripción/ })).toContainText('780.00');
  const lastPayment = livePlan.getByLabel('Monto del pago 6 (EUR)');
  await expect(lastPayment).toHaveValue('736.70');
  // Month by month: a hand-edited payment stays fixed and the rest of the price is split among the others.
  await livePlan.getByLabel('Monto del pago 1 (EUR)').fill('1000');
  await expect(lastPayment).toHaveValue('684.00'); // (4420 - 1000) / 5
  await page.getByRole('button', { name: 'Volver al reparto automático' }).click();
  await expect(lastPayment).toHaveValue('736.70');
  const planCsv = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Exportar plan (Excel / CSV)' }).click();
  expect((await planCsv).suggestedFilename()).toMatch(/plan-de-pagos\.csv$/);
  // Volume ladder and stress test come from the same engine; the 10-student group sits below 15.
  await page.getByRole('tab', { name: 'Volumen y riesgo' }).click();
  await expect(page.getByRole('table', { name: 'Precio por volumen' }).getByRole('row')).toHaveCount(6);
  // Simulator: starts on today's price; at 20% the price follows the sheet (4215 / 0.8 = 5268.75 → 5269).
  const sim = page.getByRole('region', { name: 'Variación de aforo y de % de comisión' });
  await expect(sim).toContainText('Igual al precio actual');
  await sim.getByLabel('% de comisión').fill('20');
  await expect(sim).toContainText('5,269.00 EUR');
  await expect(sim).toContainText('+69.00 EUR vs precio actual (5,200.00)');
  await expect(sim).toContainText('Comisión del grupo: 10,540.00 EUR');
  // Hand-typed final price: the % follows (1 − 4215 / 5000 = 15.70%); below cost it says so.
  const manual = sim.getByLabel('Precio manual por estudiante');
  await manual.fill('5,000');
  await expect(sim).toContainText('15.70% (base');
  await expect(sim).toContainText('−200.00 EUR vs precio actual (5,200.00)');
  await expect(sim.getByRole('button', { name: 'Aplicar al escenario' })).toBeEnabled();
  await manual.fill('4000');
  await expect(sim).toContainText('Queda debajo del costo (4,215.00 EUR).');
  await sim.getByRole('button', { name: '↺ Calculado' }).click();
  await expect(manual).toHaveValue('');
  await page.getByLabel('Mostrar al colegio el precio por rango').check();
  await page.getByRole('tab', { name: 'Propuesta' }).click();
  await page.getByRole('button', { name: 'Itinerario', exact: true }).click();
  await page.getByRole('button', { name: 'Agregar día' }).click();
  await page.getByLabel('Título').fill('Llegada a Roma');
  // Incluye / No incluye: one click on a catalog phrase, or a one-off typed with Enter.
  await page.getByRole('button', { name: 'Incluye / No incluye' }).click();
  await page.getByRole('button', { name: 'Gastos personales' }).click();
  await expect(page.getByRole('button', { name: '✕ Gastos personales' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByLabel('Otro concepto: No incluye').fill('Vuelo internacional');
  await page.getByLabel('Otro concepto: No incluye').press('Enter');
  await page.getByLabel('Párrafo de Incluye').fill('Clases por la mañana y visitas por la tarde.');
  // Ligas: a YouTube video shows as a card on the proposal.
  await page.getByRole('button', { name: 'Ligas', exact: true }).click();
  await page.getByLabel('Dirección de la liga 1').fill('https://youtu.be/abc123');
  await page.getByLabel('Título de la liga 1').fill('Así es Roma');
  await page.getByRole('button', { name: 'Guardar y calcular' }).click();
  await sheetTab.click();
  const schedule = page.getByRole('table', { name: 'Plan de pagos por estudiante' });
  await expect(schedule.getByRole('row', { name: /Inscripción/ })).toContainText('780.00'); // 15% of 5200
  await expect(schedule.getByRole('row', { name: /Pago 6 de 6/ })).toContainText('736.70');
  await expect(page.getByText('Gratuidades por ratio: 2')).toBeVisible();

  // Price edits and their saves show in the file's timeline, filterable by kind.
  await page.getByRole('button', { name: /^Bitácora/ }).click();
  await page.getByRole('button', { name: /Cambios de precio/ }).click();
  await expect(page.getByText('Editó la cotización').first()).toBeVisible();
  // Grupo y conceptos shows what was captured in the request.
  await page.getByRole('tab', { name: 'Grupo y conceptos' }).click();
  await expect(page.getByRole('heading', { name: 'Datos de la solicitud' })).toBeVisible();
  await expect(page.getByText('Roma, IT').first()).toBeVisible();
  // Its trip specifications sit in their own tab, hidden until picked.
  await expect(page.getByText('Hotel 3 estrellas')).toBeHidden();
  await page.getByRole('tab', { name: 'Especificaciones del viaje' }).click();
  await expect(page.getByText('Hotel 3 estrellas')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Requerimientos y notas' })).toHaveCount(0);
  // Not authorized yet: only a preview, which cannot be printed.
  await page.getByRole('link', { name: 'Vista previa de la propuesta' }).last().click();
  await expect(page.getByRole('button', { name: 'Imprimir o guardar PDF' })).toBeDisabled();
  await expect(page.getByRole('heading', { name: 'Plan de pagos por estudiante' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Precio por tamaño del grupo' })).toContainText('35 o más');
  await expect(page.getByText('Día 1: Llegada a Roma')).toBeVisible();
  await expect(page.getByText('Vuelo internacional')).toBeVisible();
  await expect(page.getByText('Clases por la mañana y visitas por la tarde.')).toBeVisible();
  await expect(page.getByRole('link', { name: /Así es Roma/ })).toHaveAttribute(
    'href',
    'https://youtu.be/abc123',
  );
  await page.goBack();

  page.once('dialog', (d) => d.accept('Italia base'));
  await page.getByRole('button', { name: 'Guardar como plantilla' }).click();
  await expect(page.getByText('Plantilla "Italia base" guardada para la oficina')).toBeVisible();

  await page.getByRole('link', { name: /Italia Spring Break 2027/ }).click();
  page.once('dialog', (d) => d.accept('Opción 2'));
  await page.getByRole('button', { name: 'Duplicar' }).click();
  // Every new scenario opens its sheet right away.
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Opción 2 · v1');
  await page.goBack();
  await expect(page.getByRole('link', { name: 'Opción 2' })).toBeVisible();
  await page.getByRole('button', { name: 'Expandir todo' }).click();
  await expect(page.getByRole('cell', { name: '5,200.00 EUR' })).toHaveCount(2);

  // A new scenario from the template starts with its concepts and %.
  await page.getByRole('button', { name: '+ Nuevo escenario' }).click();
  await page.getByLabel('Nombre del escenario').fill('Opción 3');
  await page.getByLabel('Empezar desde').selectOption({ label: 'Plantilla: Italia base' });
  await page.getByRole('button', { name: 'Crear escenario' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Opción 3 · v1');
  await page.goBack();
  await expect(page.getByRole('link', { name: 'Opción 3' })).toBeVisible();
  await page.getByRole('button', { name: 'Expandir todo' }).click();
  await expect(page.getByRole('cell', { name: '5,200.00 EUR' })).toHaveCount(3);

  // Advisors never see internal costs.
  const advCtx = await browser.newContext();
  await advCtx.addCookies([advisor.cookie]);
  const adv = await advCtx.newPage();
  await adv.goto(`/solicitudes/${req.id}`);
  await adv.getByRole('tab', { name: 'Datos del viaje' }).click();
  await expect(adv.getByRole('heading', { name: 'Datos' })).toBeVisible();
  await expect(adv.getByRole('heading', { name: 'Escenarios' })).toHaveCount(0);
});
