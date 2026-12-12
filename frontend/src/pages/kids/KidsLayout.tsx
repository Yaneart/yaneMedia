import { Outlet, useMatch } from 'react-router';
import { ScrollRestorationProvider, useAppScrollRestoration } from '@/features/scroll-restoration';
import { mainContentId } from '@/shared';
import { KidsSwitcher } from './KidsSwitcher';
import './kids.css';

export function KidsLayout() {
  const isCatalog = useMatch('/kids') !== null;
  const { cancelPendingRestoration, contentRef, mainRef, rowScrollRestoration, saveMainPosition } =
    useAppScrollRestoration();

  return (
    <div className="kids-layout relative flex h-dvh flex-col bg-background wide:wide-screen-scale">
      <main
        id={mainContentId}
        ref={mainRef}
        tabIndex={-1}
        className="yane-content-scrollbar min-h-0 flex-1 overflow-y-auto bg-[var(--theme-home-background)]"
        onKeyDownCapture={cancelPendingRestoration}
        onPointerDownCapture={cancelPendingRestoration}
        onScroll={saveMainPosition}
        onTouchStartCapture={cancelPendingRestoration}
        onWheelCapture={cancelPendingRestoration}
      >
        <ScrollRestorationProvider value={rowScrollRestoration}>
          <div ref={contentRef} className={isCatalog ? 'kids-view' : 'kids-view kids-media-view'}>
            <div className="kids-switch-position kids-frame mx-auto px-page">
              <KidsSwitcher />
            </div>
            <div className={isCatalog ? undefined : 'mx-auto max-w-home-content p-page'}>
              <Outlet />
            </div>
          </div>
        </ScrollRestorationProvider>
      </main>
    </div>
  );
}
