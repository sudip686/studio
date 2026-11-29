'use client';

import {useEffect, useRef, useState} from 'react';
import {REMOTE_CHANNEL, isRemoteState, type RemoteCommand, type RemoteState} from '@/lib/deck/remote-channel';

const BUTTON = {flex: 1, padding: '28px 0', border: '1px solid rgba(230,225,216,.3)', background: 'transparent', color: 'inherit', fontSize: 18, letterSpacing: '.14em', textTransform: 'uppercase'} as const;

/** Presenter remote — open in a second window next to the deck (same browser). */
export default function RemotePage() {
  const channel = useRef<BroadcastChannel | null>(null);
  const [state, setState] = useState<RemoteState | null>(null);

  useEffect(() => {
    const bc = new BroadcastChannel(REMOTE_CHANNEL);
    channel.current = bc;
    bc.onmessage = event => { if (isRemoteState(event.data)) setState(event.data); };
    bc.postMessage({type: 'hello'} satisfies RemoteCommand);
    return () => { bc.close(); channel.current = null; };
  }, []);

  const send = (command: RemoteCommand) => channel.current?.postMessage(command);
  return <main style={{background: '#0B0D10', color: '#E6E1D8', minHeight: '100svh', padding: 24, display: 'grid', gap: 16, alignContent: 'start'}}>
    <p style={{font: '400 11px var(--font-mono)', letterSpacing: '.14em', textTransform: 'uppercase', opacity: 0.6}}>
      {state ? `Act ${state.act} · ${String(state.index + 1).padStart(2, '0')} / ${String(state.total).padStart(2, '0')}` : 'Waiting for the deck window'}
    </p>
    <h1 style={{font: '600 32px/1.1 var(--font-display)', fontStretch: 'var(--font-display-stretch)'}}>{state?.label ?? 'Presenter remote'}</h1>
    <div style={{display: 'flex', gap: 12}}>
      <button style={BUTTON} type="button" onClick={() => send({type: 'prev'})}>Back</button>
      <button style={BUTTON} type="button" onClick={() => send({type: 'next'})}>Next</button>
    </div>
    <button style={BUTTON} type="button" onClick={() => send({type: 'inspect'})}>Cinema / Inspect</button>
    {state && <div style={{display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 8}}>
      {Array.from({length: state.total}, (_, index) => <button key={index} type="button" aria-label={`Go to chapter ${index + 1}`} onClick={() => send({type: 'goto', index})}
        style={{padding: '14px 0', border: '1px solid rgba(230,225,216,.3)', background: index === state.index ? 'rgba(230,225,216,.9)' : 'transparent', color: index === state.index ? '#0B0D10' : 'inherit', font: '500 14px var(--font-mono)'}}>{index + 1}</button>)}
    </div>}
  </main>;
}
