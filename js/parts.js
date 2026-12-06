// Registro de partes del cuerpo. Todo lo que depende de la malla (estaciones, línea central, línea externa, marco de la
// mano, direcciones de la vista 2D, lado) va en el meta horneado (data/<parte>.json), no aquí ni en el núcleo.
// Para añadir otra parte (p. ej. el brazo izquierdo):
//   1. hornear su malla con herramientas/web_bake.py --parte brazo_izquierdo (mismo formato .json/.bin);
//   2. declararla aquí con `data` y `activo: true` (puede reutilizar los campos de BRAZO);
//   3. añadir sus dos archivos a la lista de sw.js si debe funcionar sin conexión desde la primera visita.
// La app abre la parte de ?parte=<clave> (o la primera activa); el selector «Parte del cuerpo» recarga con esa clave.

// Campos de medida de un brazo (iguales para el derecho y el izquierdo). El 3.º número de cada campo es el ejemplo.
const BRAZO = {
  largos: [
    ['hombro_codo', '1. Hombro → codo', 32],
    ['codo_muneca', '2. Codo → muñeca', 24],
    ['hombro_muneca', '3. Hombro → muñeca', 56],
  ],
  contornos: [
    ['c_axila', '4. Contorno axila', 31],
    ['c_biceps', '5. Contorno mitad bíceps', 33],
    ['c_codo', '6. Contorno codo', 29],
    ['c_antebrazo', '7. Contorno mitad antebrazo', 30],
    ['c_muneca', '8. Contorno muñeca', 20],
  ],
  // ayuda: dónde medir (se muestra bajo cada campo y en la vista 3D)
  ayuda: {
    hombro_codo: 'Desde la punta del hombro hasta la punta del codo, por la cara externa, brazo relajado.',
    codo_muneca: 'Desde la punta del codo hasta el hueso de la muñeca, por la cara externa.',
    hombro_muneca: 'De la punta del hombro a la muñeca de una vez (≈ 1 + 2).',
    c_axila: 'Contorno del brazo a la altura de la axila, cinta horizontal.',
    c_biceps: 'Contorno a mitad de camino entre la axila y el codo, bíceps relajado.',
    c_codo: 'Contorno justo en el codo, brazo estirado.',
    c_antebrazo: 'Contorno a mitad de camino entre el codo y la muñeca.',
    c_muneca: 'Contorno en la parte más estrecha, justo encima del hueso de la muñeca.',
    largo_mano: 'Del pliegue de la muñeca a la punta del dedo corazón, mano estirada.',
    c_nudillos: 'Cinta alrededor de la mano a la altura de los nudillos, sin el pulgar. Vacío: ≈ 1,04 × muñeca.',
  },
  // Ejemplo cargable con «Cargar ejemplo» (el formulario empieza vacío). Tatuajes: [nombre, cm desde el hombro, alto].
  ejemplo: {
    cliente: 'Ejemplo',
    largo_mano: '',
    c_nudillos: '',
    tatuajes: [
      ['Tatuaje A', 9, ''],
      ['Tatuaje B', 24, ''],
      ['Bandas', 39, 6],
    ],
  },
};

export const PARTS = {
  brazo_derecho: {
    ...BRAZO,
    nombre: 'Brazo derecho',
    data: 'data/brazo_derecho',
    version: '?v=17',
    activo: true,
  },
  brazo_izquierdo: {
    ...BRAZO,
    nombre: 'Brazo izquierdo (próximamente)',
    data: 'data/brazo_izquierdo',
    version: '?v=17',
    activo: false,
  },
  pierna: { nombre: 'Pierna (próximamente)', activo: false },
};

// Parte que se abre: la de ?parte=<clave> si existe y está activa; si no, la primera activa.
export function partFromQuery(search = '') {
  const k = new URLSearchParams(search).get('parte');
  if (k && PARTS[k] && PARTS[k].activo) return k;
  return Object.keys(PARTS).find(id => PARTS[id].activo);
}
