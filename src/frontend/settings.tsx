import { Button, HelperMessage, Label, RequiredAsterisk, Select, Stack, TextArea, Textfield, Toggle, Inline, Text } from "@forge/react";
import { useState } from "react";
import type { PageView } from "../forge/page";

export interface SettingsInput {
  repos: string;
  bufferDays: string;
  issueTypeId: string | null;
  autoSync: boolean;
}

interface Props {
  settings: PageView["settings"];
  issueTypes: { id: string; name: string }[];
  issueTypesError?: string;
  saving: boolean;
  onSave: (input: SettingsInput) => void;
}

/** Repo list, due date buffer, work type and the weekly auto-sync switch. The backend validates everything again. */
export function SettingsForm({ settings, issueTypes, issueTypesError, saving, onSave }: Props) {
  const [repos, setRepos] = useState(settings.repos.join("\n"));
  const [buffer, setBuffer] = useState(String(settings.bufferDays));
  const [type, setType] = useState<string | null>(settings.issueTypeId);
  const [autoSync, setAutoSync] = useState(settings.autoSync);

  const options = issueTypes.map((t) => ({ label: t.name, value: t.id }));
  const value = (e: { target: { value?: unknown } }) => String(e.target.value ?? "");

  return (
    <Stack space="space.200">
      <Stack space="space.050">
        <Label labelFor="dr-repos">
          Repositories
          <RequiredAsterisk />
        </Label>
        <TextArea id="dr-repos" minimumRows={3} value={repos} onChange={(e) => setRepos(value(e))} placeholder={"owner/repo\nhttps://github.com/owner/repo\nbitbucket:workspace/repo@main"} />
        <HelperMessage>One per line, up to 10. Public GitHub and Bitbucket Cloud repositories; add @branch for a branch other than the default.</HelperMessage>
      </Stack>
      <Inline space="space.300" shouldWrap>
        <Stack space="space.050">
          <Label labelFor="dr-buffer">Due this many days before the date</Label>
          <Textfield id="dr-buffer" type="number" value={buffer} onChange={(e) => setBuffer(value(e))} />
        </Stack>
        <Stack space="space.050">
          <Label labelFor="dr-type">Work type for new items</Label>
          <Select
            inputId="dr-type"
            options={options}
            value={options.find((o) => o.value === type) ?? null}
            onChange={(o: { value: string } | null) => setType(o?.value ?? null)}
            placeholder="Pick a work type"
          />
          {issueTypesError ? <HelperMessage>{issueTypesError}</HelperMessage> : null}
        </Stack>
      </Inline>
      <Stack space="space.050">
        <Inline space="space.100" alignBlock="center">
          <Toggle id="dr-auto" isChecked={autoSync} onChange={() => setAutoSync((v) => !v)} />
          <Label labelFor="dr-auto">Weekly rescan also creates and updates work items</Label>
        </Inline>
        <HelperMessage>Off: the weekly rescan only refreshes this page. Items are never deleted or reopened; fixed findings get one comment.</HelperMessage>
      </Stack>
      <Inline>
        <Button appearance="primary" isDisabled={saving} onClick={() => onSave({ repos, bufferDays: buffer, issueTypeId: type, autoSync })}>
          {saving ? "Saving..." : "Save settings"}
        </Button>
      </Inline>
      {autoSync && !type ? <Text color="color.text.warning">Pick a work type, or the weekly rescan won't make work items.</Text> : null}
    </Stack>
  );
}
