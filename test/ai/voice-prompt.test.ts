import {describe, expect, it} from 'vitest';
import {
  buildVoiceGreetingInstruction,
  buildVoiceModeSection,
  buildVoiceSystemInstruction,
} from '../../src/utils/ai-prompt/voice';

describe('voice prompt', () => {
  it('voice section covers brevity, interruptions, re-greeting and mishearing', () => {
    const section = buildVoiceModeSection();
    expect(section).toContain('VOICE MODE');
    expect(section).toMatch(/one to three short sentences/i);
    expect(section).toMatch(/interrupt/i);
    expect(section).toMatch(/Greet only once/i);
    // Without call actions too: the rule about saying nothing after a goodbye
    // must not depend on end_call being available.
    expect(section).toMatch(/after you have said goodbye, say nothing more/i);
    expect(section).toMatch(/unclear/i);
    expect(section).toMatch(/this section wins/i);
  });

  it('places conversation turns before the voice section, which comes last', () => {
    const result = buildVoiceSystemInstruction('BASE CONTEXT', {
      recentTranscript: 'Host: hi\nMemento: hey',
      reflectionTopic: 'My first job',
      memoryNotes: 'It was at a bakery.',
    });
    const baseAt = result.indexOf('BASE CONTEXT');
    const reflectionAt = result.indexOf('My first job');
    const transcriptAt = result.indexOf('Host: hi');
    const voiceAt = result.indexOf('VOICE MODE');
    expect(baseAt).toBe(0);
    expect(reflectionAt).toBeGreaterThan(baseAt);
    expect(transcriptAt).toBeGreaterThan(reflectionAt);
    expect(voiceAt).toBeGreaterThan(transcriptAt);
    expect(result).toContain('It was at a bakery.');
  });

  it('puts the host overview after the base context and before the conversation', () => {
    const prompt = buildVoiceSystemInstruction('BASE', {
      hostOverview: 'ABOUT THE HOST (private data):\nPeople: Emeka (brother).',
      recentTranscript: 'Host: hi',
    });
    expect(prompt.indexOf('BASE')).toBeLessThan(
      prompt.indexOf('ABOUT THE HOST'),
    );
    expect(prompt.indexOf('ABOUT THE HOST')).toBeLessThan(
      prompt.indexOf('THIS CONVERSATION SO FAR'),
    );
  });

  it('omits empty optional blocks', () => {
    const result = buildVoiceSystemInstruction('BASE', {
      recentTranscript: '  ',
    });
    expect(result).not.toContain('THIS CONVERSATION SO FAR');
    expect(result).not.toContain('CURRENT REFLECTION');
  });

  it('greeting adapts to reflection, history, and first contact', () => {
    expect(
      buildVoiceGreetingInstruction({
        name: 'Sam',
        hasRecentTurns: false,
        reflectionTopic: 'Grandma',
      }),
    ).toContain('"Grandma"');
    expect(
      buildVoiceGreetingInstruction({name: 'Sam', hasRecentTurns: true}),
    ).toMatch(/without recapping/i);
    const first = buildVoiceGreetingInstruction({hasRecentTurns: false});
    expect(first).toMatch(/^Greet the host/);
    expect(first).toMatch(/one short/i);
    // Every greeting is for the start of the call only.
    for (const greeting of [
      first,
      buildVoiceGreetingInstruction({hasRecentTurns: true}),
      buildVoiceGreetingInstruction({
        hasRecentTurns: false,
        reflectionTopic: 'Grandma',
      }),
    ]) {
      expect(greeting).toMatch(/only at the start of the call/i);
    }
  });

  it('adds memory tool guidance only when the tool is enabled', () => {
    expect(buildVoiceModeSection()).not.toContain('search_memories');
    expect(buildVoiceModeSection({memoryTool: true})).toContain(
      'call search_memories',
    );
    expect(buildVoiceSystemInstruction('BASE', {memoryTool: true})).toContain(
      'call search_memories',
    );
  });

  // Asked "can you see my stories?", Gemini denied having any access: the
  // prompt forbade mentioning stored data and never said what to do instead.
  it('uses available host memories without claiming unsupported recall', () => {
    for (const section of [
      buildVoiceModeSection(),
      buildVoiceModeSection({memoryTool: true}),
    ]) {
      expect(section).toContain(
        'stories, memories, people and conversations actually available',
      );
      expect(section).toContain(
        'Never claim to remember a detail you do not have',
      );
    }
  });

  it('searches for general recall, not only specific events', () => {
    const section = buildVoiceModeSection({memoryTool: true});
    expect(section).toMatch(/what you remember or know about them/);
    expect(section).toMatch(/search before saying you do not know/i);
  });

  it('never narrates a search beyond a brief acknowledgement', () => {
    const section = buildVoiceModeSection({memoryTool: true});
    expect(section).toContain('Mm, let me think');
    expect(section).toMatch(
      /Never say you are searching, looking something up/,
    );
  });

  it('adds screen control guidance only when screen control is enabled', () => {
    expect(buildVoiceModeSection()).not.toContain('SCREEN CONTROL');
    const section = buildVoiceModeSection({screenControl: true});
    expect(section).toContain('press_button');
    expect(section).toMatch(/Never guess/);
    expect(section).toMatch(/need the host's own tap/);
  });

  it('adds call action guidance only when call actions are enabled', () => {
    expect(buildVoiceModeSection()).not.toContain('CALL ACTIONS');
    const section = buildVoiceModeSection({callActions: true});
    expect(section).toContain('CALL ACTIONS');
    expect(section).toContain('call end_call');
    expect(section).toContain('set_microphone');
    // Asking "keep talking?" on every screen change was a hiccup: the call
    // stays with the host on the new screen unless they said to stop.
    expect(section).toMatch(/Do not ask whether they want to keep talking/);
    expect(section).not.toMatch(
      /ask whether they want to keep talking while they look or wrap up/,
    );
    expect(buildVoiceSystemInstruction('BASE', {callActions: true})).toContain(
      'CALL ACTIONS',
    );
  });

  it('tells the model that speaking alone does not end the call or mute', () => {
    // Without these lines Gemini sometimes said "tap to unmute" or "bye"
    // without calling the tool, leaving the microphone live or the call open.
    const section = buildVoiceModeSection({callActions: true});
    expect(section).toContain('call end_call first');
    expect(section).toContain('Only end_call does.');
    expect(section).toContain('call set_microphone with muted true first');
    expect(section).toContain('Only set_microphone does');
    expect(section).toContain('never a request to mute');
  });
});

describe('voice language', () => {
  it('follows the host language instead of forcing English', () => {
    const section = buildVoiceModeSection();
    expect(section).toContain('Reply in the language the host is speaking');
    expect(section).toContain('Yoruba, Igbo, Hausa or Pidgin');
    expect(section).not.toContain('reply in English and mention once');
  });
});

describe('voice screen fields', () => {
  it('teaches dictation and in-place edits only to builds that can type', () => {
    const fields = buildVoiceModeSection({
      screenControl: true,
      screenFields: true,
    });
    expect(fields).toContain('type their words exactly');
    expect(fields).toContain('Edit in place');
    expect(buildVoiceModeSection({screenControl: true})).not.toContain(
      'type_text',
    );
  });
});
