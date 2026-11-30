/**
 * パネル開閉（高さスライド 250ms / ease-out）用 Vue <Transition> フック。
 * prefers-reduced-motion: reduce 時は高さアニメーションを止め、透明度クロスフェードのみにする。
 */
function prefersReducedMotion() {
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export const accordionTransition = {
  onBeforeEnter(el) {
    if (prefersReducedMotion()) {
      el.style.opacity = '0';
      return;
    }
    el.style.height = '0';
    el.style.opacity = '0';
    el.style.overflow = 'hidden';
  },
  onEnter(el) {
    if (prefersReducedMotion()) {
      el.style.transition = 'opacity 150ms ease-out';
      requestAnimationFrame(() => {
        el.style.opacity = '1';
      });
      return;
    }
    el.style.transition = 'height 250ms cubic-bezier(0, 0, 0.2, 1), opacity 250ms cubic-bezier(0, 0, 0.2, 1)';
    el.style.height = `${el.scrollHeight}px`;
    el.style.opacity = '1';
  },
  onAfterEnter(el) {
    el.style.height = '';
    el.style.opacity = '';
    el.style.overflow = '';
    el.style.transition = '';
  },
  onBeforeLeave(el) {
    if (prefersReducedMotion()) {
      el.style.opacity = '1';
      return;
    }
    el.style.height = `${el.scrollHeight}px`;
    el.style.opacity = '1';
    el.style.overflow = 'hidden';
  },
  onLeave(el) {
    if (prefersReducedMotion()) {
      el.style.transition = 'opacity 150ms ease-out';
      requestAnimationFrame(() => {
        el.style.opacity = '0';
      });
      return;
    }
    // リフローを確定させてから 0 へ縮める（退場はやや短め 200ms）
    void el.offsetHeight;
    el.style.transition = 'height 200ms cubic-bezier(0, 0, 0.2, 1), opacity 150ms cubic-bezier(0, 0, 0.2, 1)';
    el.style.height = '0';
    el.style.opacity = '0';
  },
  onAfterLeave(el) {
    el.style.height = '';
    el.style.opacity = '';
    el.style.overflow = '';
    el.style.transition = '';
  },
};
