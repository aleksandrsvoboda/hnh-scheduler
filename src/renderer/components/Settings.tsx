import React, { useState, useEffect } from 'react';
import { Config } from '../types';
import InfoTooltip from './InfoTooltip';
import ServerPanel from './ServerPanel';
import ServerSettings from './ServerSettings';

const Settings: React.FC = () => {
  const [config, setConfig] = useState<Config | null>(null);
  const [originalConfig, setOriginalConfig] = useState<Config | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [appVersion, setAppVersion] = useState<string>('');
  const [unlockStep, setUnlockStep] = useState(0); // 0 = not started, 1 = version clicks, 2 = schema clicks
  const [unlockClicks, setUnlockClicks] = useState(0);
  const [showAdvancedToast, setShowAdvancedToast] = useState(false);
  const [unlockTimeout, setUnlockTimeout] = useState<NodeJS.Timeout | null>(null);
  // The server's page, or this desktop window while it shows the paired server
  const inBrowser = window.api.mode === 'browser';
  const [showingServer, setShowingServer] = useState(false);
  const serverView = inBrowser || showingServer;

  // Custom confirmation dialog state
  const [confirmDialog, setConfirmDialog] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
    onCancel: () => void;
  }>({
    isOpen: false,
    title: '',
    message: '',
    onConfirm: () => {},
    onCancel: () => {}
  });

  useEffect(() => {
    loadConfig();
  }, []);

  const loadConfig = async () => {
    try {
      setLoading(true);
      const [currentConfig, version] = await Promise.all([
        window.api.settings.get(),
        window.api.app.getVersion()
      ]);
      if (!inBrowser && window.api.remote) {
        const r = await window.api.remote.status().catch(() => null);
        setShowingServer(!!r?.paired && r.view === 'server');
      }
      setConfig(currentConfig);
      setOriginalConfig(currentConfig); // Store original values for comparison
      setAppVersion(version);
    } catch (error) {
      console.error('Failed to load config:', error);
    } finally {
      setLoading(false);
    }
  };

  // Custom confirmation dialog helper
  const showConfirmDialog = (title: string, message: string, onConfirm: () => void) => {
    setConfirmDialog({
      isOpen: true,
      title,
      message,
      onConfirm: () => {
        setConfirmDialog(prev => ({ ...prev, isOpen: false }));
        onConfirm();
      },
      onCancel: () => {
        setConfirmDialog(prev => ({ ...prev, isOpen: false }));
      }
    });
  };

  const handleSave = async () => {
    if (!config || !originalConfig) return;

    try {
      setSaving(true);

      // Check if auto-startup setting changed - use specific method for proper OS registration
      if (!serverView && config.autostartOnLogin !== originalConfig.autostartOnLogin) {
        await window.api.settings.updateAutostartOnLogin(config.autostartOnLogin);
      }

      // Save all other settings using generic method
      await window.api.settings.set(config);

      // Update original config to reflect saved state
      setOriginalConfig(config);

      showConfirmDialog(
        'Settings Saved',
        'All settings have been saved successfully!',
        () => {} // Just close the dialog
      );
    } catch (error) {
      console.error('Failed to save settings:', error);
      showConfirmDialog(
        'Save Failed',
        `Failed to save settings: ${(error as Error).message}`,
        () => {} // Just close the dialog
      );
    } finally {
      setSaving(false);
    }
  };

  const handleConfigChange = (field: keyof Config, value: any) => {
    if (!config) return;
    setConfig(prev => ({
      ...prev!,
      [field]: value
    }));
  };

  const handleOpenDataDir = async () => {
    try {
      await window.api.app.openDataDir();
    } catch (error) {
      console.error('Failed to open data directory:', error);
    }
  };

  const handleJavaPathChange = async (javaPath: string) => {
    try {
      const updatedConfig = await window.api.settings.updateJavaPath(javaPath);
      setConfig(updatedConfig);
    } catch (error) {
      console.error('Failed to update Java path:', error);
      showConfirmDialog(
        'Update Failed',
        `Failed to update Java path: ${(error as Error).message}`,
        () => {} // Just close the dialog
      );
    }
  };

  const handleHafenPathChange = async (hafenPath: string) => {
    try {
      const updatedConfig = await window.api.settings.updateHafenPath(hafenPath);
      setConfig(updatedConfig);
    } catch (error) {
      console.error('Failed to update Hafen path:', error);
      showConfirmDialog(
        'Update Failed',
        `Failed to update Hafen path: ${(error as Error).message}`,
        () => {} // Just close the dialog
      );
    }
  };

  const handleJavaVersionChange = async (isJava18: boolean) => {
    try {
      const updatedConfig = await window.api.settings.updateJavaVersion(isJava18);
      setConfig(updatedConfig);
    } catch (error) {
      console.error('Failed to update Java version:', error);
      showConfirmDialog(
        'Update Failed',
        `Failed to update Java version: ${(error as Error).message}`,
        () => {} // Just close the dialog
      );
    }
  };

  const handleMinimizeToTrayChange = async (enabled: boolean) => {
    try {
      const updatedConfig = await window.api.settings.updateMinimizeToTray(enabled);
      setConfig(updatedConfig);
    } catch (error) {
      console.error('Failed to update minimize to tray setting:', error);
      showConfirmDialog(
        'Update Failed',
        `Failed to update minimize to tray setting: ${(error as Error).message}`,
        () => {} // Just close the dialog
      );
    }
  };

  const handleBrowseJavaPath = async () => {
    try {
      const filePath = await window.api.app.browseFile({
        title: 'Select Java Executable',
        filters: [
          { name: 'Executable Files', extensions: ['exe'] },
          { name: 'All Files', extensions: ['*'] }
        ]
      });
      
      if (filePath) {
        await handleJavaPathChange(filePath);
      }
    } catch (error) {
      console.error('Failed to browse for Java path:', error);
      showConfirmDialog(
        'Browse Failed',
        'Failed to browse for Java executable.',
        () => {} // Just close the dialog
      );
    }
  };

  const handleBrowseHafenPath = async () => {
    try {
      const filePath = await window.api.app.browseFile({
        title: 'Select Hafen JAR File',
        filters: [
          { name: 'JAR Files', extensions: ['jar'] },
          { name: 'All Files', extensions: ['*'] }
        ]
      });

      if (filePath) {
        await handleHafenPathChange(filePath);
      }
    } catch (error) {
      console.error('Failed to browse for Hafen path:', error);
      showConfirmDialog(
        'Browse Failed',
        'Failed to browse for Hafen JAR file.',
        () => {} // Just close the dialog
      );
    }
  };

  const resetUnlockSequence = () => {
    setUnlockStep(0);
    setUnlockClicks(0);
    if (unlockTimeout) {
      clearTimeout(unlockTimeout);
      setUnlockTimeout(null);
    }
  };

  const startUnlockTimeout = () => {
    if (unlockTimeout) clearTimeout(unlockTimeout);
    const timeout = setTimeout(() => {
      resetUnlockSequence();
    }, 5000); // Reset if no clicks within 5 seconds
    setUnlockTimeout(timeout);
  };

  const handleVersionClick = () => {
    if (config?.advancedMode) return; // Already unlocked

    // Must be step 0 or 1 to click version
    if (unlockStep === 0 || unlockStep === 1) {
      const newStep = 1;
      const newClicks = unlockStep === 1 ? unlockClicks + 1 : 1;

      setUnlockStep(newStep);
      setUnlockClicks(newClicks);
      startUnlockTimeout();

      // After 5 version clicks, move to step 2
      if (newClicks >= 5) {
        setUnlockStep(2);
        setUnlockClicks(0);
      }
    } else {
      // Clicked version when should click schema - reset
      resetUnlockSequence();
    }
  };

  const handleSchemaClick = async () => {
    if (config?.advancedMode) return; // Already unlocked

    // Must be on step 2 to click schema
    if (unlockStep === 2) {
      const newClicks = unlockClicks + 1;
      setUnlockClicks(newClicks);
      startUnlockTimeout();

      // After 3 schema clicks, unlock!
      if (newClicks >= 3) {
        resetUnlockSequence();
        try {
          const updatedConfig = { ...config!, advancedMode: true };
          await window.api.settings.set({ advancedMode: true });
          setConfig(updatedConfig);
          setShowAdvancedToast(true);
          setTimeout(() => setShowAdvancedToast(false), 3000);
        } catch (error) {
          console.error('Failed to enable advanced mode:', error);
        }
      }
    } else {
      // Clicked schema at wrong time - reset
      resetUnlockSequence();
    }
  };

  if (loading) {
    return (
      <div className="text-center mt-4">
        <div className="spinner"></div>
        <p className="mt-2">Loading settings...</p>
      </div>
    );
  }

  if (!config) {
    return (
      <div className="text-center mt-4">
        <p className="text-error">Failed to load configuration</p>
        <button className="btn btn-primary mt-2" onClick={loadConfig}>
          Retry
        </button>
      </div>
    );
  }

  return (
    <div>
      <div className="flex gap-2 mb-4">
        <h1 className="flex-1">Settings</h1>
        <button 
          className="btn btn-success btn-large" 
          onClick={handleSave}
          disabled={saving}
          style={{ fontWeight: '600', minWidth: '120px' }}
        >
          {saving ? 'Saving...' : '💾 Save Settings'}
        </button>
      </div>

      <div className="max-w-2xl">
        {!inBrowser && <ServerPanel />}

        {serverView && <ServerSettings inBrowser={inBrowser} />}

        {!serverView && (<>
        {/* Scenarios Information */}
        <div className="settings-section settings-info-section">
          <h3>Scenarios</h3>
          <p className="form-help">
            Scenarios are automatically loaded from Nurgling's data folder:
            <br />
            <code>%APPDATA%/Haven and Hearth/scenarios.nurgling.json</code> on Windows,
            <br />
            <code>~/.haven/scenarios.nurgling.json</code> on Linux and macOS
          </p>
        </div>

        </>)}

        {/* Execution Settings */}
        <div className="settings-section">
          <h3>Execution Settings</h3>
          
          <div className="form-group">
            <label className="form-label">
              Global Concurrency Limit
              <InfoTooltip text="Controls how many scenarios can run at the same time across all schedules. Higher values allow more parallel execution but use more system resources." />
            </label>
            <input
              type="number"
              className="form-input"
              value={config.globalConcurrencyLimit}
              onChange={(e) => handleConfigChange('globalConcurrencyLimit', parseInt(e.target.value))}
              min="1"
              max="50"
            />
          </div>

          {serverView && (
            <>
              <div className="form-group">
                <label className="form-label">
                  Memory per run (MB)
                  <InfoTooltip text="Java heap for each headless run (and each browser game counts against the same limit). Raise it if runs fail with OutOfMemoryError." />
                </label>
                <input
                  type="number"
                  className="form-input"
                  value={config.heapMb || 1536}
                  onChange={(e) => handleConfigChange('heapMb', parseInt(e.target.value))}
                  min="512"
                  max="32768"
                  step="256"
                />
              </div>
              <div className="form-group">
                <label className="form-label">Log Retention (Days)</label>
                <input
                  type="number"
                  className="form-input"
                  value={config.logRetentionDays}
                  onChange={(e) => handleConfigChange('logRetentionDays', parseInt(e.target.value))}
                  min="1"
                  max="365"
                />
              </div>
            </>
          )}
        </div>

        {!serverView && (<>

        {/* Game Configuration */}
        <div className="settings-section">
          <h3>Game Configuration</h3>
          
          <div className="form-group">
            <label className="form-label">
              Java Path
              <InfoTooltip text="Path to the Java executable. Use 'java' if Java is in your system PATH, or specify the full path to java.exe. Must be compatible with your Haven & Hearth client version. Java 21 is recommended for optimal performance." />
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                className="form-input flex-1"
                value={config.javaPath || ''}
                onChange={(e) => handleJavaPathChange(e.target.value)}
                placeholder="java"
              />
              <button className="btn btn-secondary" onClick={handleBrowseJavaPath}>
                Browse
              </button>
            </div>
          </div>

          <div className="form-group">
            <label className="form-label">
              Hafen JAR Path
              <InfoTooltip text="Path to your Haven & Hearth client JAR file (typically hafen.jar). Use Browse to locate the file." />
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                className="form-input flex-1"
                value={config.hafenPath || ''}
                onChange={(e) => handleHafenPathChange(e.target.value)}
                placeholder="hafen.jar"
              />
              <button className="btn btn-secondary" onClick={handleBrowseHafenPath}>
                Browse
              </button>
            </div>
          </div>

          <div className="form-checkbox-group">
            <input
              type="checkbox"
              id="java18"
              checked={config.isJava18 || false}
              onChange={(e) => handleJavaVersionChange(e.target.checked)}
            />
            <div>
              <label className="form-checkbox-label" htmlFor="java18">
                Java 18+ (Oracle)
              </label>
              <p className="form-help">
                Enable if using Java 18 or newer. Adds required export flags for modern Java versions.
              </p>
            </div>
          </div>

          {config.advancedMode && (
            <div className="form-checkbox-group">
              <input
                type="checkbox"
                id="headlessMode"
                checked={config.headlessMode || false}
                onChange={(e) => handleConfigChange('headlessMode', e.target.checked)}
              />
              <div>
                <label className="form-checkbox-label" htmlFor="headlessMode">
                  Run in headless mode
                  <InfoTooltip text="Run scenarios without the game window. Significantly reduces GPU usage, ideal for running multiple bots or server deployments. Disable for visual debugging." />
                </label>
                <p className="form-help">
                  No game window will be shown. Reduces resource usage but prevents visual debugging.
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Window Management */}
        <div className="settings-section">
          <h3>Window Management</h3>
          
          <div className="form-checkbox-group">
            <input
              type="checkbox"
              id="autoMinimizeWindow"
              checked={config.autoMinimizeWindow || false}
              onChange={(e) => handleConfigChange('autoMinimizeWindow', e.target.checked)}
            />
            <div>
              <label className="form-checkbox-label" htmlFor="autoMinimizeWindow">
                Auto-minimize game windows
                <InfoTooltip text="Automatically minimize the Haven & Hearth client window when a scheduled run starts. Works on Windows, macOS, and Linux." />
              </label>
              <p className="form-help">
                Game windows will be minimized after launching.
              </p>
            </div>
          </div>

          <div className="form-checkbox-group">
            <input
              type="checkbox"
              id="minimizeToTray"
              checked={config.minimizeToTray || false}
              onChange={(e) => handleMinimizeToTrayChange(e.target.checked)}
            />
            <div>
              <label className="form-checkbox-label" htmlFor="minimizeToTray">
                Minimize to system tray
                <InfoTooltip text="When closing the app window, hide it to the system tray instead of quitting completely. Click the tray icon to restore the window or right-click to quit." />
              </label>
              <p className="form-help">
                App will hide to tray instead of closing when you click the X button.
              </p>
            </div>
          </div>

        </div>

        {/* Screenshot Settings */}
        <div className="settings-section">
          <h3>Screenshot Settings</h3>

          <div className="form-checkbox-group">
            <input
              type="checkbox"
              id="timeoutScreenshots"
              checked={config.timeoutScreenshots || false}
              onChange={(e) => handleConfigChange('timeoutScreenshots', e.target.checked)}
            />
            <div>
              <label className="form-checkbox-label" htmlFor="timeoutScreenshots">
                Enable timeout screenshots
                <InfoTooltip text="Automatically capture a screenshot of the game window when a run is killed due to timeout. Screenshots are stored locally and can be viewed in the run history." />
              </label>
              <p className="form-help">
                Screenshots will be taken before terminating timed-out runs for debugging purposes.
              </p>
            </div>
          </div>

          <div className="form-group">
            <label className="form-label">
              Screenshot capture timeout (seconds)
              <InfoTooltip text="Maximum time to wait when capturing a screenshot before giving up. If the screenshot cannot be captured within this time, the process will be killed anyway." />
            </label>
            <input
              type="number"
              className="form-input"
              value={Math.round((config.screenshotTimeout || 3000) / 1000)}
              onChange={(e) => handleConfigChange('screenshotTimeout', parseInt(e.target.value) * 1000)}
              min="1"
              max="10"
              disabled={!config.timeoutScreenshots}
            />
          </div>

          <div className="form-group">
            <label className="form-label">
              Screenshot retention (days)
              <InfoTooltip text="Number of days to keep screenshot files. Older screenshots will be automatically deleted. Leave empty to use the same retention as run history logs." />
            </label>
            <input
              type="number"
              className="form-input"
              value={config.screenshotRetentionDays || ''}
              onChange={(e) => handleConfigChange('screenshotRetentionDays', e.target.value ? parseInt(e.target.value) : undefined)}
              min="1"
              max="365"
              placeholder={`Default: ${config.logRetentionDays} days`}
              disabled={!config.timeoutScreenshots}
            />
          </div>
        </div>

        {/* System Settings */}
        <div className="settings-section">
          <h3>System Settings</h3>
          
          <div className="form-group">
            <label className="form-label">
              <input
                type="checkbox"
                checked={config.autostartOnLogin}
                onChange={(e) => handleConfigChange('autostartOnLogin', e.target.checked)}
                style={{ marginRight: '8px' }}
              />
              Start HnH Scheduler automatically on login
            </label>
            <p className="text-muted text-small mt-1">
              Automatically launch the application when you log in to your computer.
            </p>
          </div>

          <div className="form-group">
            <label className="form-label">
              Log Retention (Days)
              <InfoTooltip text="How long to keep run history logs before automatic cleanup. Older log files are automatically deleted to save disk space." />
            </label>
            <input
              type="number"
              className="form-input"
              value={config.logRetentionDays}
              onChange={(e) => handleConfigChange('logRetentionDays', parseInt(e.target.value))}
              min="1"
              max="365"
            />
          </div>

          {config.dataDir && (
            <div className="form-group">
              <label className="form-label">Custom Data Directory</label>
              <div className="flex gap-2">
                <input
                  type="text"
                  className="form-input flex-1"
                  value={config.dataDir}
                  onChange={(e) => handleConfigChange('dataDir', e.target.value)}
                  placeholder="Leave empty for default location"
                />
                <button className="btn btn-secondary" onClick={handleOpenDataDir}>
                  Open
                </button>
              </div>
              <p className="form-help">
                Override the default data directory location. Restart required after changing.
              </p>
            </div>
          )}
        </div>

        {/* Data Management */}
        <div className="settings-section">
          <h3>Data Management</h3>
          
          <div className="flex gap-2">
            <button className="btn btn-secondary" onClick={handleOpenDataDir}>
              Open Data Folder
            </button>
          </div>
          
          <p className="form-help">
            Access your configuration files, logs, and backup files.
          </p>
        </div>

        </>)}

        {/* Status Information */}
        <div className="settings-section settings-info-section">
          <h3>System Information</h3>

          <div className="text-small">
            <div className="mb-1">
              <strong>App Version:</strong>{' '}
              <span
                onClick={handleVersionClick}
                style={{ userSelect: 'none' }}
              >
                {appVersion || 'Loading...'}
              </span>
              {config.advancedMode && (
                <span style={{ marginLeft: '8px', color: 'var(--ok)', fontSize: '11px' }}>
                  (Advanced)
                </span>
              )}
            </div>
            <div className="mb-1">
              <strong>Schema Version:</strong>{' '}
              <span
                onClick={handleSchemaClick}
                style={{ userSelect: 'none' }}
              >
                {config.schemaVersion}
              </span>
            </div>
            <div className="mb-1">
              <strong>Data Directory:</strong> {config.dataDir || 'Default (AppData)'}
            </div>
            <div className="mb-1">
              <strong>Scenarios File:</strong> Haven and Hearth AppData folder (fixed location)
            </div>
          </div>
        </div>
      </div>

      {/* Advanced Mode Toast */}
      {showAdvancedToast && (
        <div style={{
          position: 'fixed',
          bottom: '24px',
          left: '50%',
          transform: 'translateX(-50%)',
          backgroundColor: 'var(--accent)',
          color: 'var(--ink)',
          padding: '12px 24px',
          borderRadius: '0',
          boxShadow: '0 4px 12px rgba(0, 0, 0, 0.15)',
          zIndex: 1001,
          fontWeight: 500
        }}>
          Advanced mode enabled
        </div>
      )}

      {/* Custom Confirmation Dialog */}
      {confirmDialog.isOpen && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          backgroundColor: 'rgba(0, 0, 0, 0.5)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000
        }}>
          <div style={{
            backgroundColor: 'var(--surface)',
            border: '1px solid var(--accent)',
            borderRadius: '0',
            padding: '24px',
            maxWidth: '400px',
            width: '90%',
            boxShadow: '0 10px 25px rgba(0, 0, 0, 0.2)'
          }}>
            <h3 style={{ margin: '0 0 16px 0', color: 'var(--text)' }}>
              {confirmDialog.title}
            </h3>
            <p style={{ margin: '0 0 24px 0', color: 'var(--dim)', lineHeight: '1.5' }}>
              {confirmDialog.message}
            </p>
            <div style={{ display: 'flex', gap: '12px', justifyContent: 'flex-end' }}>
              <button
                className="btn btn-secondary"
                onClick={confirmDialog.onCancel}
              >
                Cancel
              </button>
              <button
                className={`btn ${confirmDialog.title.includes('Save') || confirmDialog.title.includes('Update') ? 'btn-primary' : 'btn-danger'}`}
                onClick={confirmDialog.onConfirm}
              >
                {confirmDialog.title.includes('Save') || confirmDialog.title.includes('Update') ? 'OK' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Settings;