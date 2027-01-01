let activeScrollFrame = null;

export function scrollToTop() {
  if(activeScrollFrame !== null){
    window.cancelAnimationFrame(activeScrollFrame);
    activeScrollFrame = null;
  }
  if(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches){
    window.scrollTo(0, 0);
    return;
  }

  const startY = window.scrollY;
  if(startY <= 0) return;
  const isLargeScreen = window.matchMedia('(min-width: 721px)').matches;
  const duration = isLargeScreen
    ? Math.min(4500, Math.max(1200, startY * 0.3))
    : Math.min(1400, Math.max(800, startY * 0.18));
  const startTime = performance.now();
  const animate = timestamp => {
    const progress = Math.min((timestamp - startTime) / duration, 1);
    const easedProgress = 0.5 - Math.cos(Math.PI * progress) / 2;
    window.scrollTo(0, Math.round(startY * (1 - easedProgress)));
    if(progress < 1){
      activeScrollFrame = window.requestAnimationFrame(animate);
    }else{
      activeScrollFrame = null;
    }
  };
  activeScrollFrame = window.requestAnimationFrame(animate);
}

export function initScrollToTopButton(button) {
  const updateVisibility = () => {
    const scrollableHeight = document.documentElement.scrollHeight - window.innerHeight;
    const scrollProgress = scrollableHeight > 0 ? window.scrollY / scrollableHeight : 0;
    const isVisible = scrollProgress > 0.3;
    button.classList.toggle('is-visible', isVisible);
    button.setAttribute('aria-hidden', String(!isVisible));
  };

  button.addEventListener('click', () => {
    scrollToTop();
  });
  window.addEventListener('scroll', updateVisibility, { passive: true });
  window.addEventListener('resize', updateVisibility);
  updateVisibility();
}
