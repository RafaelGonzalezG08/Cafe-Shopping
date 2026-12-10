/**
 * Genera un .xlsx EN EL DISPOSITIVO (antes lo armaba el backend con exceljs,
 * ver backend/src/common/xlsx.util.ts). La nube no puede: armar un Excel de
 * miles de filas no entra en sus 10 ms de CPU por peticion.
 *
 * exceljs pesa bastante, asi que se carga solo cuando alguien exporta (import
 * dinamico), no con el resto de la app.
 */
export async function generarXlsx(hoja: string, filas: Record<string, unknown>[]): Promise<Blob> {
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(hoja);
  const encabezados = filas.length > 0 ? Object.keys(filas[0]) : [];
  ws.columns = encabezados.map((h) => ({ header: h, key: h }));
  for (const fila of filas) ws.addRow(fila);
  ws.getRow(1).font = { bold: true };
  // Ancho de cada columna segun su texto mas largo (entre 10 y 60).
  ws.columns.forEach((col) => {
    let ancho = String(col.header ?? '').length;
    col.eachCell?.({ includeEmpty: false }, (celda) => {
      ancho = Math.max(ancho, String(celda.value ?? '').length);
    });
    col.width = Math.min(60, Math.max(10, ancho + 2));
  });
  const datos = await wb.xlsx.writeBuffer();
  return new Blob([datos], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
