// Registro de partes del cuerpo. Todo lo que depende de la malla (estaciones, línea central, línea externa, marco de la
// mano, direcciones de la vista 2D, lado) va en el meta horneado (data/<parte>.json), no aquí ni en el núcleo.
// Las partes con `espejo` reutilizan el mismo .json/.bin: el núcleo refleja la base al cargarla.
// Para una parte con malla propia, hornearla con herramientas/web_bake.py --parte <clave>, declararla con
// `data` y `activo: true` y añadir ambos archivos a sw.js para el uso sin conexión.
// La app abre ?parte=<clave> (o la primera parte activa); el selector abre una ficha nueva para la parte elegida.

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

const BRAZO_HBM = { ...BRAZO, data: 'data/brazo_derecho', version: '?v=18', activo: true };
export const PARTS = {
  brazo_derecho: { ...BRAZO_HBM, nombre: 'Brazo derecho' },
  brazo_izquierdo: {
    ...BRAZO_HBM,
    nombre: 'Brazo izquierdo',
    espejo: true,
  },
  pierna: { nombre: 'Pierna (próximamente)', activo: false },
};

// Parte que se abre: la de ?parte=<clave> si existe y está activa; si no, la primera activa.
export function partFromQuery(search = '') {
  const k = new URLSearchParams(search).get('parte');
  if (k && PARTS[k] && PARTS[k].activo) return k;
  return Object.keys(PARTS).find(id => PARTS[id].activo);
}
