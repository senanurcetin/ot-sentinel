'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import type { Metrics, LogEntry, ThreatMitigationAlertInput } from '@/lib/types';
import Header from '@/components/header';
import MetricCard from '@/components/metric-card';
import NetworkTopology from '@/components/network-topology';
import AnalyticsCharts from '@/components/analytics-charts';
import AuditLog from '@/components/audit-log';
import ThreatAlertDialog from '@/components/threat-alert-dialog';
import { useToast } from '@/hooks/use-toast';
import { ShieldCheck, ShieldAlert, Gauge, Thermometer, Waves, Activity } from 'lucide-react';
import ForensicReportDialog from './forensic-report-dialog';
import SensorContributions from '@/components/sensor-contributions';

/**
 * The maximum number of data points to display on the charts.
 */
const MAX_CHART_POINTS = 60;

/**
 * The maximum number of log entries to store and display.
 */
const MAX_LOG_ENTRIES = 100;

/**
 * The cooldown period in milliseconds before showing another threat alert.
 */
const ALERT_COOLDOWN_MS = 5000;

/**
 * The main dashboard component for the OT-Sentinel application.
 * It orchestrates data fetching, state management, and renders all sub-components.
 */
export default function Dashboard() {
  // Core state for the latest metrics received from the API
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [connectionState, setConnectionState] = useState<'connecting' | 'active' | 'unavailable'>('connecting');
  // State for time-series data for the analytics charts
  const [chartData, setChartData] = useState<{ time: string; temp?: number; traffic?: number }[]>([]);
  // State for the audit log entries
  const [logs, setLogs] = useState<LogEntry[]>([]);
  // State to control the "Simulate Attack" mode
  const [isAttackMode, setAttackMode] = useState(false);
  
  // State to track the number of threats detected in the current session
  const [activeThreats, setActiveThreats] = useState(0);
  // State to control the visibility of the threat alert dialog
  const [showThreatAlert, setShowThreatAlert] = useState(false);
  const [showForensicReport, setShowForensicReport] = useState(false);
  // State to manage the cooldown period for showing alerts
  const [alertCooldown, setAlertCooldown] = useState(false);
  const { toast } = useToast();

  // Refs to get the current value of state within callbacks without causing re-renders.
  // They are synced after each commit; writing refs during render is unsafe in concurrent React.
  const showThreatAlertRef = useRef(showThreatAlert);
  const alertCooldownRef = useRef(alertCooldown);
  useEffect(() => {
    showThreatAlertRef.current = showThreatAlert;
    alertCooldownRef.current = alertCooldown;
  }, [showThreatAlert, alertCooldown]);

  /**
   * Toggles the attack simulation mode on and off.
   * @param checked - The new state of the attack mode switch.
   */
  const handleAttackModeChange = (checked: boolean) => {
    // Do not show SECURE risk readings from a previous simulation mode.
    setMetrics(null);
    setChartData([]);
    setConnectionState('connecting');
    // Any dialog or cooldown belongs to the previous simulation mode.
    // Explicitly dismiss it so an old alert cannot reopen in the new mode.
    setShowThreatAlert(false);
    setAlertCooldown(false);
    setAttackMode(checked);
    toast({
      title: `Attack Simulation ${checked ? 'Enabled' : 'Disabled'}`,
      description: `The system is now ${checked ? 'simulating an attack' : 'in normal operation'}.`,
      variant: checked ? 'destructive' : 'default',
    });
    // Reset threat count when attack mode is disabled
    if (!checked) {
      setActiveThreats(0);
    }
  };
  
  /**
   * Processes new metrics data received from the API.
   * Updates chart data, logs, and triggers threat alerts if necessary.
   * This function is memoized with useCallback to prevent unnecessary re-creations.
   * @param newMetrics - The latest metrics data object.
   */
  const processNewMetrics = useCallback((newMetrics: Metrics) => {
    setMetrics(newMetrics);
    setConnectionState('active');

    // Update chart data, keeping it within MAX_CHART_POINTS
    setChartData((prev) => [
      ...prev.slice(prev.length >= MAX_CHART_POINTS ? 1 : 0),
      {
        time: newMetrics.timestamp,
        temp: newMetrics.metrics.temp,
        traffic: newMetrics.traffic_volume,
      },
    ]);

    // Create and prepend a new log entry, keeping the list within MAX_LOG_ENTRIES
    const newLog: LogEntry = {
      id: newMetrics.timestamp + Math.random(),
      timestamp: newMetrics.timestamp,
      sourceIp: newMetrics.network_traffic,
      payload: newMetrics.log_entry,
      status: newMetrics.status,
    };

    setLogs((prev) => [newLog, ...prev].slice(0, MAX_LOG_ENTRIES));
    
    // Trigger a threat alert if a critical event occurs and we're not in a cooldown period.
    if (newMetrics.status === 'CRITICAL' && !showThreatAlertRef.current && !alertCooldownRef.current) {
        setActiveThreats(prev => prev + 1);
        setShowThreatAlert(true);
    }
  }, []);

  /**
   * Sets up an interval to fetch metrics data from the API every second.
   * The attack mode status is passed as a query parameter to the API.
   */
  useEffect(() => {
    // A slow or reordered response must never replace fresh detector evidence.
    // Abort the previous mode's request on mode change and unmount.
    const controller = new AbortController();
    let inFlight = false;
    const fetchData = async () => {
      if (inFlight || controller.signal.aborted) return;
      inFlight = true;
      try {
        const response = await fetch(`/api/metrics?attack=${isAttackMode}`, {
          signal: controller.signal,
          cache: 'no-store',
        });
        if (!response.ok) throw new Error('Network response was not ok');
        const data: Metrics = await response.json();
        if (!controller.signal.aborted) processNewMetrics(data);
      } catch (error) {
        if (!controller.signal.aborted) {
          setConnectionState('unavailable');
          // Disconnects must close an alert based on no-longer-current data.
          setShowThreatAlert(false);
          console.error('Failed to fetch metrics:', error);
        }
      } finally {
        inFlight = false;
      }
    };

    const intervalId = setInterval(fetchData, 1000);
    return () => {
      clearInterval(intervalId);
      controller.abort();
    };
  }, [processNewMetrics, isAttackMode]);

  /**
   * Handles the opening and closing of the threat alert dialog.
   * When the dialog is closed, it initiates a cooldown period.
   * @param isOpen - The new state of the dialog.
   */
  const handleAlertOpenChange = (isOpen: boolean) => {
    setShowThreatAlert(isOpen);
    // When the dialog is closed, start the cooldown
    if (!isOpen) {
      setAlertCooldown(true);
      setTimeout(() => {
        setAlertCooldown(false);
      }, ALERT_COOLDOWN_MS);
    }
  };

  // Do not treat cached readings as a current security verdict when
  // the simulated telemetry transport is unavailable.
  const visibleMetrics = connectionState === 'unavailable' ? null : metrics;
  const systemStatus = visibleMetrics?.status || 'UNKNOWN';
  const riskScore = visibleMetrics ? `${visibleMetrics.risk_score}/100` : 'N/A';

  // Data sent to the LLM: the detector's verdict and the sensors behind it.
  const threatDataForAI: ThreatMitigationAlertInput | null = visibleMetrics
    ? {
        timestamp: visibleMetrics.timestamp,
        metrics: visibleMetrics.metrics,
        network_traffic: visibleMetrics.network_traffic,
        status: visibleMetrics.status,
        anomaly_score: visibleMetrics.anomaly_score,
        risk_score: visibleMetrics.risk_score,
        per_sensor_contributions: visibleMetrics.per_sensor_contributions,
        log_entry: visibleMetrics.log_entry,
      }
    : null;

  return (
    <div className="nexusena-dashboard flex h-screen w-full flex-col bg-background font-body">
      <Header 
        isAttackMode={isAttackMode} 
        onAttackModeChange={handleAttackModeChange} 
        onShowReport={() => setShowForensicReport(true)}
      />
      <main className="flex-1 p-4 sm:p-6 lg:p-8 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1740px] space-y-6">
          <section className="nexusena-hero" aria-label="OT security monitoring overview">
            <div className="nexusena-kicker mb-3">NEXUSENA / OT SECURITY INTELLIGENCE · 02</div>
            <div className="relative z-[1] flex flex-wrap items-end justify-between gap-4">
              <div>
                <h2 className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">Industrial Security Overview</h2>
                <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">Live application simulation · statistical anomaly scoring · explainable industrial telemetry</p>
              </div>
              <div className="flex flex-wrap gap-2" aria-label="Source and status">
                <span className="nexusena-connection-indicator" data-state={connectionState} role="status" aria-live="polite">
                  <span className="nexusena-connection-dot" aria-hidden="true" />
                  {connectionState === 'active' ? 'DEMO TELEMETRY CONNECTED'
                    : connectionState === 'unavailable' ? 'TELEMETRY INTERRUPTED' : 'CONNECTING TO DEMO STREAM'}
                </span>
                <span className="nexusena-source-tag">SIMULATED OT STREAM</span>
                <span className="nexusena-source-tag">STATISTICAL DETECTOR</span>
                <span className="nexusena-source-tag">NOT PHYSICAL PLANT DATA</span>
                <Link href="/case-study" className="nexusena-source-tag inline-flex items-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:hidden">VIEW CASE STUDY →</Link>
                <Link href="/offline-replay" className="nexusena-source-tag inline-flex items-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:hidden">OFFLINE REPLAY →</Link>
              </div>
            </div>
          </section>
          <div className="nexusena-section-label">01 / Operational security posture</div>
          <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
            <MetricCard
              title="System Status"
              value={systemStatus}
              icon={systemStatus === 'SECURE' ? ShieldCheck : systemStatus === 'CRITICAL' ? ShieldAlert : Activity}
              valueClassName={systemStatus === 'SECURE' ? 'text-emerald-500' : systemStatus === 'CRITICAL' ? 'text-rose-500' : 'text-muted-foreground'}
              description={systemStatus === 'SECURE' ? 'All systems nominal' : systemStatus === 'CRITICAL' ? 'Anomaly detected!' : connectionState === 'unavailable' ? 'Telemetry unavailable — verdict not current' : 'Waiting for first telemetry sample'}
              className="xl:col-span-2"
            />
             <MetricCard
              title="Temperature"
              value={`${visibleMetrics?.metrics.temp.toFixed(1) ?? 'N/A'} °C`}
              icon={Thermometer}
              valueClassName={visibleMetrics && visibleMetrics.metrics.temp > 80 ? 'text-rose-500' : 'text-foreground'}
            />
            <MetricCard
              title="Vibration"
              value={`${visibleMetrics?.metrics.vibration.toFixed(3) ?? 'N/A'} g`}
              icon={Waves}
               valueClassName={visibleMetrics && visibleMetrics.metrics.vibration > 0.5 ? 'text-rose-500' : 'text-foreground'}
            />
            <MetricCard
              title="Risk Score"
              value={riskScore}
              icon={Gauge}
              valueClassName={visibleMetrics && visibleMetrics.status === 'CRITICAL' ? 'text-rose-500' : 'text-foreground'}
              description="Statistical detector, 0 = nominal"
            />
            <MetricCard
              title="Active Threats"
              value={activeThreats}
              icon={Activity}
              description="Critical events in this session"
            />
          </div>
          <div className="nexusena-section-label">02 / Network and anomaly observability</div>
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
            <div className="lg:col-span-2">
              <NetworkTopology status={systemStatus} />
            </div>
            <div className="lg:col-span-3">
              <AnalyticsCharts data={chartData} connectionState={connectionState} />
            </div>
          </div>
          <div className="nexusena-section-label">03 / Detector evidence and incident history</div>
          <SensorContributions
            contributions={visibleMetrics?.per_sensor_contributions ?? []}
            riskScore={visibleMetrics?.risk_score ?? null}
          />
          <div>
            <AuditLog logs={logs} />
          </div>
        </div>
      </main>
      <ThreatAlertDialog 
        open={showThreatAlert && connectionState === 'active'} 
        onOpenChange={handleAlertOpenChange}
        threatData={threatDataForAI}
      />
      <ForensicReportDialog
        open={showForensicReport}
        onOpenChange={setShowForensicReport}
        logs={logs}
      />
    </div>
  );
}
