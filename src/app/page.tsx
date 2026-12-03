import {
  AudioLines,
  CircleHelp,
  Clapperboard,
  Cloud,
  Headphones,
  Import,
  Layers3,
  Mic2,
  Play,
  Plus,
  Settings2,
  Sparkles,
  Upload,
  Volume2,
  Waves,
} from "lucide-react";

const tracks = [
  { label: "Original audio", icon: Volume2, color: "bg-slate-400", width: "73%" },
  { label: "Dubbed voice", icon: Mic2, color: "bg-violet-400", width: "58%" },
];

export default function Home() {
  return (
    <main className="studio-shell">
      <aside className="sidebar">
        <a aria-label="Dub Studio home" className="brand" href="#">
          <span className="brand-mark"><AudioLines size={19} /></span>
          <span>dub<span className="brand-light">studio</span></span>
        </a>

        <div className="workspace-switcher">
          <span className="workspace-avatar">D</span>
          <span className="workspace-name">My workspace<small>Free plan</small></span>
          <Settings2 className="muted-icon" size={16} />
        </div>

        <p className="nav-heading">WORKSPACE</p>
        <nav className="primary-nav" aria-label="Main navigation">
          <a className="nav-item active" href="#"><Clapperboard size={17} /> Studio</a>
          <a className="nav-item" href="#"><Layers3 size={17} /> Projects</a>
          <a className="nav-item" href="#"><Cloud size={17} /> Shared with me</a>
        </nav>

        <div className="sidebar-bottom">
          <div className="credit-card">
            <div className="credit-title"><Sparkles size={15} /> Free credits <span>0 / 10 min</span></div>
            <div className="credit-meter"><span /></div>
            <p>Your local workspace is ready. Connect a provider when you&apos;re ready to dub.</p>
          </div>
          <a className="nav-item" href="#"><CircleHelp size={17} /> Help center</a>
          <div className="profile-row">
            <span className="profile-avatar">Y</span>
            <span className="profile-name">Your account<small>Local workspace</small></span>
            <Settings2 className="muted-icon" size={16} />
          </div>
        </div>
      </aside>

      <section className="main-panel">
        <header className="topbar">
          <div className="breadcrumbs"><span>Workspace</span><span className="crumb-slash">/</span><strong>Studio</strong></div>
          <div className="topbar-actions"><span className="status-pill"><span /> All changes saved</span><button aria-label="Help" className="icon-button"><CircleHelp size={18} /></button></div>
        </header>

        <div className="content">
          <div className="page-heading">
            <div><p className="eyebrow">YOUR CREATIVE WORKSPACE</p><h1>Good morning. <span>Ready to make it speak?</span></h1><p className="intro">Dub a video into any language, with every voice in sync.</p></div>
            <button className="button button-secondary"><Import size={16} /> Import project</button>
          </div>

          <section aria-labelledby="create-heading" className="create-card">
            <div className="create-copy">
              <span className="kicker"><Sparkles size={14} /> START A NEW PROJECT</span>
              <h2 id="create-heading">Your next story,<br />in another language.</h2>
              <p>Bring a video or audio clip. We&apos;ll help you translate, voice, and fine-tune every moment.</p>
              <button className="button button-primary"><Plus size={17} /> Create a project</button>
              <p className="privacy-note"><span /> Your media stays in your browser until you choose to process it.</p>
            </div>
            <div aria-hidden="true" className="sound-art">
              <div className="art-glow" />
              <div className="art-disc"><div className="art-center"><Waves size={35} /></div></div>
              <span className="art-orbit orbit-one" /><span className="art-orbit orbit-two" />
              <span className="art-label label-one"><Headphones size={14} /> Original</span>
              <span className="art-label label-two"><AudioLines size={14} /> Your dub</span>
            </div>
          </section>

          <div className="section-heading"><div><h2>Recent projects</h2><p>Pick up where you left off.</p></div><button className="text-button">View all <span>→</span></button></div>

          <section aria-label="Recent projects" className="project-card">
            <div className="project-preview"><div className="preview-sun" /><div className="preview-hill hill-back" /><div className="preview-hill hill-front" /><span className="preview-duration">00:32</span><button aria-label="Play sample project" className="preview-play"><Play size={15} fill="currentColor" /></button></div>
            <div className="project-details">
              <div className="project-title-row"><div><h3>Untitled project</h3><p>Created just now <span>·</span> Draft</p></div><button aria-label="Project options" className="icon-button"><Settings2 size={17} /></button></div>
              <div className="track-list">{tracks.map((track) => {
                const Icon = track.icon;
                return <div className="track-row" key={track.label}><Icon className="track-icon" size={14} /><span className="track-name">{track.label}</span><div className="track-lane"><span className={`waveform ${track.color}`} style={{ width: track.width }} /></div></div>;
              })}</div>
              <div className="project-footer"><span><span className="language-dot" /> English <span className="language-arrow">→</span> Spanish</span><span className="project-state"><span /> Ready to edit</span></div>
            </div>
          </section>

          <div className="empty-hint"><Upload size={15} /><span>Have a clip ready?</span><button className="text-button">Drop a file here <span>↗</span></button></div>
        </div>
        <footer className="footer"><span>Dub Studio <span>·</span> Make every voice heard</span><span>Built for creators, everywhere.</span></footer>
      </section>
    </main>
  );
}
