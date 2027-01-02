"use client";

import { useState, useCallback, useRef } from "react";
import { useAuth } from "@/context/AuthContext";
import { modules } from "@/lib/config";
import {
  MOMENTUM_PEOPLE_TABS,
  getMomentumPeopleTabLabel,
  resolveMomentumPeopleHeader,
  resolveMomentumPeopleTabKey,
  type MomentumPeopleTab,
} from "@/lib/people-panel";
import PeoplePanel from "@/components/PeoplePanel";
import MomentumPanel from "@/components/MomentumPanel";

export default function MomentumPeopleCard() {
  const { authenticated } = useAuth();
  const [momentumConfigured, setMomentumConfigured] = useState(false);
  const [activeTab, setActiveTab] = useState<MomentumPeopleTab>("people");
  const tabRefs = useRef<Partial<Record<MomentumPeopleTab, HTMLButtonElement | null>>>({});

  const handleConfigured = useCallback((ok: boolean) => {
    setMomentumConfigured(ok);
    if (!ok) setActiveTab("people");
  }, []);

  const handleTabKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>, current: MomentumPeopleTab) => {
      const next = resolveMomentumPeopleTabKey(e.key, current);
      if (!next) return;
      e.preventDefault();
      setActiveTab(next);
      tabRefs.current[next]?.focus();
    },
    []
  );

  if (!authenticated) return null;

  const showTabs = modules.momentum && modules.people && momentumConfigured;
  const headerTitle = resolveMomentumPeopleHeader(modules.people, showTabs);
  const momentumHidden = !(activeTab === "momentum" || !modules.people);
  const peopleHidden = !(activeTab === "people" || !showTabs);

  return (
    <div className="feed-widget glass-sm mp-card">
      <div className="feed-widget-header mp-header">
        <span>{headerTitle}</span>
        {showTabs && (
          <div className="mp-tabs" role="tablist" aria-label="People and Momentum views">
            {MOMENTUM_PEOPLE_TABS.map((tab) => {
              const selected = activeTab === tab;
              return (
                <button
                  key={tab}
                  ref={(el) => {
                    tabRefs.current[tab] = el;
                  }}
                  id={`mp-tab-${tab}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls={`mp-panel-${tab}`}
                  tabIndex={selected ? 0 : -1}
                  className={`mp-tab${selected ? " active" : ""}`}
                  onClick={() => setActiveTab(tab)}
                  onKeyDown={(e) => handleTabKeyDown(e, tab)}
                >
                  {getMomentumPeopleTabLabel(tab)}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Keep MomentumPanel mounted (hidden when inactive) so it can probe configuration smoothly */}
      {modules.momentum && (
        <div
          id={showTabs ? "mp-panel-momentum" : undefined}
          role={showTabs ? "tabpanel" : undefined}
          aria-labelledby={showTabs ? "mp-tab-momentum" : undefined}
          hidden={momentumHidden}
          className={`mp-pane${momentumHidden ? " mp-hidden" : ""}`}
        >
          <MomentumPanel embedded onConfiguredChange={handleConfigured} />
        </div>
      )}

      {modules.people && (
        <div
          id={showTabs ? "mp-panel-people" : undefined}
          role={showTabs ? "tabpanel" : undefined}
          aria-labelledby={showTabs ? "mp-tab-people" : undefined}
          hidden={peopleHidden}
          className={`mp-pane${peopleHidden ? " mp-hidden" : ""}`}
        >
          <PeoplePanel embedded />
        </div>
      )}
    </div>
  );
}
