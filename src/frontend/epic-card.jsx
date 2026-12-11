import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Inline, Link, Lozenge, SectionMessage, Spinner, Stack, Text } from '@forge/react';
import { invoke } from '@forge/bridge';

/** Lozenge appearance for each status: red, yellow and green. */
const APPEARANCE = { RED: 'removed', AMBER: 'moved', GREEN: 'success' };
const LABEL = { RED: 'Red: decision needed', AMBER: 'Amber: watch', GREEN: 'Green: ready' };

/** "10 Dec 2026, 21:27 UTC" from an ISO time. */
function when(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.valueOf())) return 'an unknown time';
  return `${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}, ${date.toISOString().slice(11, 16)} UTC`;
}

function Card() {
  const [status, setStatus] = useState(null);

  useEffect(() => {
    invoke('getBriefingStatus')
      .then(setStatus)
      .catch(() => setStatus({ state: 'error', message: 'The briefing status could not be read. Try again later.' }));
  }, []);

  if (!status) return <Spinner label="Loading the briefing status" />;

  if (status.state === 'none') {
    return (
      <Stack space="space.100">
        <Text>No decision briefing has been published for this epic yet.</Text>
        <Text>In Rovo, choose Decision Briefing Agent and ask it to publish a briefing for this epic.</Text>
      </Stack>
    );
  }
  if (status.state === 'hidden') {
    return <Text>A decision briefing exists for this epic, but you do not have permission to open its Confluence page.</Text>;
  }
  if (status.state === 'error') {
    return <SectionMessage appearance="warning"><Text>{status.message}</Text></SectionMessage>;
  }

  const { overall, counts } = status;
  return (
    <Stack space="space.150">
      <Lozenge appearance={APPEARANCE[overall]} isBold>{LABEL[overall]}</Lozenge>
      <Inline space="space.100">
        <Lozenge appearance="removed">{`Red ${counts.red}`}</Lozenge>
        <Lozenge appearance="moved">{`Amber ${counts.amber}`}</Lozenge>
        <Lozenge appearance="success">{`Green ${counts.green}`}</Lozenge>
      </Inline>
      <Text>{`Published ${when(status.generatedAt)}${status.pageVersion ? `, page version ${status.pageVersion}` : ''}.`}</Text>
      {status.pageUrl ? <Link href={status.pageUrl} openNewTab>Open the briefing</Link> : null}
      <Text>Counts are from the last published briefing. Publish again for current data.</Text>
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <Card />
  </React.StrictMode>
);
