// Contador de quadros por segundo dos canvases do Hub. Só existe no modo dev:
// hero.ts o cria sob `import.meta.env.DEV`, então o build de produção não o
// inclui nem o executa (J0.2, para o dono medir os 120 fps).

/** Conta quadros desenhados e, a cada `windowMs`, entrega a média por segundo. */
export function createFpsMeter(report: (fps: number) => void, windowMs = 5000) {
  let started = -1;
  let count = 0;
  return {
    /** Chame uma vez por quadro realmente desenhado, com o `now` do requestAnimationFrame. */
    tick(now: number) {
      if (started < 0) started = now;
      count++;
      const elapsed = now - started;
      if (elapsed >= windowMs) {
        report((count * 1000) / elapsed);
        started = now;
        count = 0;
      }
    },
  };
}
