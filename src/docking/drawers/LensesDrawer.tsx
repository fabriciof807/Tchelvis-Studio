import React from 'react';
import { useWorkspaceStore } from '../../store/workspaceStore';
import { useI18n } from '../../i18n/useI18n';

export const LensesDrawer: React.FC = () => {
  const { t } = useI18n();
  const lenses = useWorkspaceStore((s) => s.lenses);
  const requestOpenPanel = useWorkspaceStore((s) => s.requestOpenPanel);

  return (
    <div className="drawer-section">
      <div className="drawer-header">
        <span>{t('drawer.lenses')}</span>
      </div>
      <div className="drawer-scroll">
        {lenses.length === 0 ? (
          <div className="drawer-empty">{t('drawer.noLenses')}</div>
        ) : (
          lenses.map((lens) => (
            <button
              key={lens.lens_id}
              type="button"
              className="drawer-list-item"
              onClick={() =>
                requestOpenPanel('lens', lens.title, {
                  lensId: lens.lens_id,
                  title: lens.title,
                })
              }
            >
              <div className="drawer-item-title">{lens.title}</div>
              <span className="muted-text">{lens.lens_id}</span>
            </button>
          ))
        )}
      </div>
    </div>
  );
};
