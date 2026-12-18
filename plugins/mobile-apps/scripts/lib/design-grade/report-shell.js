'use strict';

// The report shell shared with the audit-permissions report (skills/audit-permissions/assets/audit-report.html):
// a verbatim copy of its <style> block, so both evaluation reports look and navigate the same way.
// design-grade-engine.test.js fails when the two differ; copy the template's <style> block here after changing it.

const SHELL_CSS = `
:root {
  --bg:#faf9f8; --surface:#ffffff; --surface2:#f3f2f1; --surface3:#edebe9;
  --border:#e1dfdd; --border-light:#c8c6c4;
  --text:#323130; --text-dim:#605e5c; --text-bright:#201f1e;
  --accent:#0078d4; --accent-bg:#0078d40a; --accent-border:#0078d425;
  --critical:#d13438; --critical-bg:#d134380a; --critical-border:#d1343825;
  --warning:#ca5010; --warning-bg:#ca50100a; --warning-border:#ca501025;
  --pass:#107c10; --pass-bg:#107c100a; --pass-border:#107c1025;
  --info:#0078d4; --info-bg:#0078d40a; --info-border:#0078d425;
  --purple:#8764b8; --purple-bg:#8764b80a; --purple-border:#8764b825;
  --mono:'Cascadia Code','Consolas',monospace;
  --sans:'Segoe UI','Segoe UI Web (West European)',-apple-system,system-ui,sans-serif;
  --radius:8px; --radius-sm:4px;
  --shadow-4:0 1.6px 3.6px 0 rgba(0,0,0,0.132),0 0.3px 0.9px 0 rgba(0,0,0,0.108);
  --shadow-8:0 3.2px 7.2px 0 rgba(0,0,0,0.132),0 0.6px 1.8px 0 rgba(0,0,0,0.108);
}
*{margin:0;padding:0;box-sizing:border-box;}
html{scroll-behavior:smooth;}
body{font-family:var(--sans);background:var(--bg);color:var(--text);font-size:14px;line-height:1.6;}


/* Top Bar */
.topbar{z-index:100;background:var(--surface);box-shadow:var(--shadow-4);padding:14px 28px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;}
.topbar-left{display:flex;align-items:center;gap:14px;}
.logo{width:36px;height:36px;object-fit:contain;display:block;flex-shrink:0;}
.topbar-title{font-size:16px;font-weight:700;color:var(--text-bright);}
.topbar-sub{font-size:11px;color:var(--text-dim);margin-top:1px;}

/* Layout */
.layout{display:flex;min-height:calc(100vh - 61px);}

/* Sidebar */
.sidebar{width:200px;background:var(--surface);border-right:1px solid var(--border);padding:20px 0;flex-shrink:0;}
.nav-btn{display:flex;align-items:center;gap:10px;width:100%;padding:11px 22px;background:none;border:none;border-left:2px solid transparent;color:var(--text-dim);font-size:13px;font-weight:500;cursor:pointer;font-family:var(--sans);text-align:left;transition:all 0.15s;position:relative;}
.nav-btn:hover{color:var(--text);background:var(--surface2);}
.nav-btn.active{color:var(--accent);font-weight:600;border-left-color:var(--accent);background:var(--accent-bg);}
.nav-btn .nav-icon{font-size:15px;opacity:0.5;width:18px;text-align:center;}
.nav-btn.active .nav-icon{opacity:0.9;}
.nav-badge{position:absolute;right:14px;font-size:10px;font-family:var(--mono);padding:1px 6px;border-radius:8px;font-weight:700;}

/* Content */
.content{flex:1;padding:32px 40px;max-width:960px;}
.section{display:none;}
.section.active{display:block;animation:fadeIn 0.3s ease;}
@keyframes fadeIn{from{opacity:0;transform:translateY(8px);}to{opacity:1;transform:translateY(0);}}

h2{font-size:21px;font-weight:800;color:var(--text-bright);letter-spacing:-0.3px;margin-bottom:5px;}
.section-desc{font-size:13px;color:var(--text-dim);margin-bottom:20px;}
h3{font-size:15px;font-weight:700;color:var(--text-bright);margin-top:24px;margin-bottom:12px;}

/* Cards */
.card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:18px 20px;margin-bottom:10px;transition:box-shadow 0.2s;}
.card:hover{box-shadow:var(--shadow-4);}

/* Stats Grid */
.stats-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:24px;}
.stat-card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:18px 16px;text-align:center;position:relative;overflow:hidden;box-shadow:var(--shadow-4);}
.stat-card::after{content:'';position:absolute;top:0;left:50%;transform:translateX(-50%);width:40px;height:2px;border-radius:0 0 2px 2px;}
.stat-num{font-size:28px;font-weight:800;font-family:var(--mono);line-height:1;}
.stat-label{font-size:10px;color:var(--text-dim);text-transform:uppercase;letter-spacing:1px;margin-top:6px;}

/* Severity badges */
.severity{font-size:9px;font-weight:700;padding:3px 8px;border-radius:3px;font-family:var(--mono);display:inline-block;text-transform:uppercase;letter-spacing:0.5px;}
.sev-legend{font-size:11px;color:var(--text-dim);line-height:1.75;margin-top:10px;}
.sev-legend b{font-weight:700;}
.severity-critical{color:var(--critical);background:var(--critical-bg);border:1px solid var(--critical-border);}
.severity-warning{color:var(--warning);background:var(--warning-bg);border:1px solid var(--warning-border);}
.severity-info{color:var(--info);background:var(--info-bg);border:1px solid var(--info-border);}
.severity-pass{color:var(--pass);background:var(--pass-bg);border:1px solid var(--pass-border);}
.severity-major{color:var(--critical);background:var(--critical-bg);border:1px solid var(--critical-border);}
.severity-minor{color:var(--warning);background:var(--warning-bg);border:1px solid var(--warning-border);}

/* Root-cause badges */
.rc{font-size:10px;font-weight:600;padding:2px 8px;border-radius:10px;display:inline-block;white-space:nowrap;}
.rc-permissions{color:var(--accent);background:var(--accent-bg);border:1px solid var(--accent-border);}
.rc-mixed{color:var(--purple);background:var(--purple-bg);border:1px solid var(--purple-border);}
.rc-upstream{color:var(--info);background:var(--info-bg);border:1px solid var(--info-border);}
.rootcause-block{background:var(--surface2);border-left:2px solid var(--purple);border-radius:var(--radius-sm);padding:10px 14px;margin-top:10px;font-size:12px;color:var(--text);line-height:1.7;}

/* Finding cards */
.finding-card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);margin-bottom:12px;transition:box-shadow 0.2s;overflow:hidden;}
.finding-card:hover{box-shadow:var(--shadow-4);}
.finding-header{display:flex;align-items:flex-start;gap:12px;padding:16px 20px;cursor:pointer;-webkit-user-select:none;user-select:none;}
.finding-header:hover{background:var(--surface2);}
.finding-title{font-size:14px;font-weight:600;color:var(--text-bright);flex:1;}
.finding-table{font-size:11px;color:var(--accent);background:var(--accent-bg);padding:1px 6px;border-radius:3px;border:1px solid var(--accent-border);font-family:var(--mono);}
.finding-chevron{color:var(--text-dim);font-size:12px;transition:transform 0.2s;flex-shrink:0;margin-top:3px;}
.finding-card.expanded .finding-chevron{transform:rotate(90deg);}
.finding-body{display:none;padding:0 20px 16px;border-top:1px solid var(--border);}
.finding-card.expanded .finding-body{display:block;animation:fadeIn 0.2s ease;}

/* Field label */
.field-label{font-size:11px;font-weight:600;color:var(--text-dim);text-transform:uppercase;letter-spacing:0.5px;margin-bottom:4px;}

/* Reasoning & fix blocks */
.reasoning-block{background:var(--surface2);border-left:2px solid var(--accent);border-radius:var(--radius-sm);padding:10px 14px;margin-top:10px;font-size:12px;color:var(--text);line-height:1.7;}
.fix-block{background:var(--pass-bg);border-left:2px solid var(--pass);border-radius:var(--radius-sm);padding:10px 14px;margin-top:8px;font-size:12px;color:var(--text);line-height:1.7;}
.fix-block strong{color:var(--pass);}

/* Scope Tags */
.scope-tag{font-size:10px;font-weight:700;padding:2px 8px;border-radius:3px;font-family:var(--mono);display:inline-block;text-align:center;min-width:58px;}
.scope-Global{color:var(--critical);background:var(--critical-bg);border:1px solid var(--critical-border);}
.scope-Contact{color:var(--pass);background:var(--pass-bg);border:1px solid var(--pass-border);}
.scope-Account{color:var(--accent);background:var(--accent-bg);border:1px solid var(--accent-border);}
.scope-Parent{color:var(--purple);background:var(--purple-bg);border:1px solid var(--purple-border);}
.scope-Self{color:var(--text-dim);background:var(--surface2);border:1px solid var(--border);}

/* Privilege Chips */
.priv{font-size:9px;font-weight:700;padding:2px 5px;border-radius:3px;font-family:var(--mono);}
.priv-on{color:var(--pass);background:var(--pass-bg);}
.priv-off{color:var(--text-dim);background:var(--surface2);opacity:0.5;}

/* Inventory table */
.inv-table{width:100%;border-collapse:collapse;font-size:13px;margin:10px 0;}
.inv-table th{text-align:left;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.8px;color:var(--text-dim);padding:10px 12px;border-bottom:2px solid var(--border);}
.inv-table td{padding:10px 12px;border-bottom:1px solid var(--border);vertical-align:top;}
.inv-table tr:last-child td{border-bottom:none;}
.inv-table tr:hover td{background:var(--surface2);}

/* Filter buttons */
.filter-bar{display:flex;gap:6px;margin-bottom:16px;flex-wrap:wrap;}
.filter-btn{padding:5px 12px;border:1px solid var(--border);border-radius:var(--radius-sm);background:var(--surface);color:var(--text-dim);font-size:12px;font-weight:600;cursor:pointer;font-family:var(--sans);transition:all 0.15s;}
.filter-btn:hover{border-color:var(--border-light);color:var(--text);}
.filter-btn.active{background:var(--accent-bg);border-color:var(--accent-border);color:var(--accent);}
.filter-count{font-family:var(--mono);font-size:10px;margin-left:4px;opacity:0.7;}
.filter-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:10px;}
.filter-select{padding:5px 8px;border:1px solid var(--border);border-radius:var(--radius-sm);background:var(--surface);color:var(--text);font-size:12px;font-family:var(--sans);max-width:260px;}
.filter-select-label{font-size:11px;font-weight:600;color:var(--text-dim);text-transform:uppercase;letter-spacing:0.5px;}
.filter-summary{font-size:12px;color:var(--text-dim);margin-left:auto;}

/* Issue buckets and answer controls */
.issue-id{margin-top:12px;font-size:10px;color:var(--text-dim);font-family:var(--mono);word-break:break-all;}
.finding-main{flex:1;min-width:0;}
.finding-buckets{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;}
.bucket{font-size:10px;font-weight:600;padding:1px 8px;border-radius:10px;background:var(--surface2);border:1px solid var(--border);color:var(--text-dim);white-space:nowrap;}
.answer-group{display:flex;align-items:center;gap:4px;flex-shrink:0;}
.answer-label{font-size:11px;color:var(--text-dim);margin-right:2px;}
.useful-btn,.fix-toggle{border:1px solid var(--border);background:var(--surface);border-radius:var(--radius-sm);padding:1px 8px;cursor:pointer;font-size:11px;font-weight:600;line-height:1.7;color:var(--text-dim);font-family:var(--sans);white-space:nowrap;}
.useful-btn:hover,.fix-toggle:hover{border-color:var(--border-light);background:var(--surface2);}
.useful-btn.useful-yes.active{background:var(--pass-bg);border-color:var(--pass);color:var(--pass);}
.useful-btn.useful-no.active{background:var(--critical-bg);border-color:var(--critical);color:var(--critical);}
.fix-toggle{margin-left:6px;}
.fix-toggle.active{background:var(--accent-bg);border-color:var(--accent);color:var(--accent);}

/* Feedback panel */
.feedback-panel{position:sticky;top:0;z-index:5;background:var(--surface);border:1px solid var(--accent-border);border-radius:var(--radius);padding:12px 16px;margin:14px 0 6px;box-shadow:var(--shadow-4);display:flex;align-items:center;gap:14px;flex-wrap:wrap;}
.feedback-stats{font-size:13px;color:var(--text);flex:1;min-width:200px;}
.feedback-stats strong{color:var(--text-bright);}
.feedback-title{font-size:14px;font-weight:700;color:var(--text-bright);margin-bottom:2px;}
.feedback-note{font-size:11px;color:var(--text-dim);line-height:1.6;margin-top:2px;}
.feedback-submit{padding:6px 14px;border:1px solid var(--accent);border-radius:var(--radius-sm);background:var(--accent);color:#fff;font-size:12px;font-weight:600;cursor:pointer;font-family:var(--sans);}
.feedback-submit:disabled{opacity:0.45;cursor:not-allowed;}
.issues-callout{background:#fff4ce;border:1px solid #f4d98b;border-left:4px solid #e3a400;font-weight:500;border-radius:var(--radius-sm);padding:9px 14px;margin-bottom:10px;font-size:13px;color:var(--text-bright);line-height:1.6;}
.issues-callout a{color:var(--accent);font-weight:700;}
.submit-result{flex-basis:100%;font-size:12px;line-height:1.7;border-radius:var(--radius-sm);}
.submit-result.has-fix{background:transparent;border:none;padding:0;}
.result-line{font-weight:600;}
.result-line.ok{color:var(--pass);}
.result-line.error{color:var(--critical);font-weight:500;}
.result-line.info{color:var(--text-dim);font-weight:500;}
.next-step{margin-top:8px;background:#eaf3fd;border:2px solid var(--accent);border-radius:var(--radius);padding:12px 16px;box-shadow:0 2px 10px rgba(0,120,212,0.18);}
.next-step:first-child{margin-top:0;}
.next-step-title{font-size:15px;font-weight:800;color:var(--accent);margin-bottom:6px;display:flex;align-items:center;gap:8px;}
.next-step ol{margin:0 0 0 20px;padding:0;font-size:13px;color:var(--text-bright);line-height:1.8;}
.next-step li strong{color:var(--text-bright);}
.next-step-sub{font-weight:400;color:var(--text-dim);font-size:12px;}
.next-step.pulse{animation:nextStepPulse 1.2s ease-out 2;}
@keyframes nextStepPulse{0%{box-shadow:0 0 0 0 rgba(0,120,212,0.55);}100%{box-shadow:0 0 0 14px rgba(0,120,212,0);}}
@media (prefers-reduced-motion: reduce){.next-step.pulse{animation:none;}}
.fix-message{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px;}
.fix-message code{font-family:var(--mono);font-size:13px;font-weight:600;color:var(--text-bright);background:var(--surface);border:1px solid var(--accent-border);border-radius:var(--radius-sm);padding:4px 10px;word-break:break-all;}
.fix-copy{padding:1px 8px;border:1px solid var(--accent-border);border-radius:var(--radius-sm);background:var(--surface);color:var(--accent);font-size:11px;font-weight:600;cursor:pointer;font-family:var(--sans);}

/* Responsive */
@media(max-width:768px){
  .sidebar{display:none;}
  .content{padding:20px 16px;}
  .stats-grid{grid-template-columns:repeat(2,1fr);}
}
`;

module.exports = { SHELL_CSS };
