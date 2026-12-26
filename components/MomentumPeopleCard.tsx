"use client";

import { useState, useCallback } from "react";
import { useAuth } from "@/context/AuthContext";
import { modules } from "@/lib/config";
import PeoplePanel from "@/components/PeoplePanel";
import MomentumPanel from "@/components/MomentumPanel";

type Tab = "people" | "momentum";

export default function MomentumPeopleCard() {
  const { authenticated } = useAuth();
  const [momentumConfigured, setMomentumConfigured] = useState(false);
  const [activeTab, setActiveTab] = useState<Tab>("people");

  const handleConfigured = useCallback((ok: boolean) => {
    setMomentumConfigured(ok);
    if (!ok) setActiveTab("people");
  }, []);

  if (!authenticated) return null;

  const showTabs = modules.momentum && modules.people && momentumConfigured;
  const headerTitle = !modules.people ? "Momentum" : showTabs ? "Momentum & People" : "People";

  return (
    <div className="feed-widget glass-sm mp-card">
      <div className="feed-widget-header mp-header">
        <span>{headerTitle}</span>
        {showTabs && (
          <div className="mp-tabs" role="tablist" aria-label="People and Momentum views">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "people"}
              className={`mp-tab${activeTab === "people" ? " active" : ""}`}
              onClick={() => setActiveTab("people")}
            >
              People
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "momentum"}
              className={`mp-tab${activeTab === "momentum" ? " active" : ""}`}
              onClick={() => setActiveTab("momentum")}
            >
              Momentum
            </button>
          </div>
        )}
      </div>

      {/* Keep MomentumPanel mounted (hidden when inactive) so it can probe configuration smoothly */}
      {modules.momentum && (
        <div className={`mp-pane${activeTab === "momentum" || !modules.people ? "" : " mp-hidden"}`}>
          <MomentumPanel embedded onConfiguredChange={handleConfigured} />
        </div>
      )}

      {modules.people && (
        <div className={`mp-pane${activeTab === "people" || !showTabs ? "" : " mp-hidden"}`}>
          <PeoplePanel embedded />
        </div>
      )}
    </div>
  );
}
