GLOBAL DOTS EDITOR
==================
Works fully offline. Nothing to install: it needs only Windows and a browser (Edge/Chrome).

THREE WAYS TO RUN IT
  W) WEB LINK + SHARED FOLDER (no server, recommended)
     The program is a web page (GitHub Pages). Everybody opens the link in Edge or Chrome, types their name,
     and chooses the team's shared folder once. Everything is saved in that folder.
       Setup (once, by one person):
        1. Run  Prepare Shared Folder.ps1 -Share \\server\share\GlobalDots
           (creates data\, Projects\, and copies the dictionary + braille font into the share).
           Give the team Modify permission on that share.
        2. Put the repository on GitHub (only the program: dictionary, font and projects are NOT uploaded),
           Settings > Pages > Source: GitHub Actions. The link is  https://<owner>.github.io/<repo>/
        3. Everybody opens the link, chooses the shared folder, and works.
       Notes: Edge/Chrome only. After restarting the browser one click on "Reconnect" may be needed.
       Ollama (optional) must run on each person's own PC; set OLLAMA_ORIGINS=https://<owner>.github.io
       and restart Ollama. Without it the offline AI and the knowledge search still work.
       Updating the program = push to GitHub; everybody gets it on the next page load.
       If two people save the very same project at the same moment, the last save wins.

  A) TEAM SERVER (recommended for production, several users at the same time)
     One PC (or a Windows server) runs the program. Everybody else only opens a web address.
       1. Put the GlobalDotsEditor folder on the server PC or on a shared folder that PC can reach.
          (Optional) Run  Publish to Shared Folder.ps1 -Target \\server\share\GlobalDotsEditor
       2. On the server PC, ONCE:  right-click  "Setup Team Server (run once as administrator).bat"
          > Run as administrator.   (opens port 8765 for the local network)
       3. Double-click  "Start Team Server.bat"  and keep the window open.
          It prints the address, e.g.  http://MYPC:8765/
       4. Everybody opens that address in Edge/Chrome and types their name once.
          Each person's projects are kept in their own folder:  Projects\<name>\
       Dictionary, new signs, styles, the AI's learning and the knowledge documents are SHARED by the team.
       Exports can be downloaded to the user's own PC from the "Project finished" window.
       To start it automatically with Windows: Task Scheduler > Create Task > "At startup" > run
       "Start Team Server.bat" (Run whether the user is logged on or not).
       Settings (projects folder, Ollama address) are changed only on the server PC.

  B) PERSONAL (each person runs it themselves)
     Double-click  "Launch Global Dots Editor.bat"  (also works from a shared folder).
     Opens http://localhost:8765 on that PC only. If the folder is shared, set  "perUser": "true"  in
     data\settings.json so each Windows user gets their own projects subfolder.

HOW TO WORK
  1. Write in the middle pane. Each BLOCK is one sentence/paragraph with its own STYLE.
     Enter = new block.  Ctrl+1..8 = apply a style.  Paste several lines = several blocks.
  2. The right pane shows the Global Dots page (27 lines x 34 cells) instantly.
     Switch between Braille font and ASCII. Click a row to jump to its block.
  3. Left pane, tab STYLES: change, for each style, where the first line starts, where the run-over
     lines start, blank line before/after, and a line (any ASCII characters) before/after the text.
     Styles included: Title, Subheading, New Paragraph, Main Thought, Dependent Thought,
     Box Main Thought, Box Dependent Thought, Page Break. You can duplicate styles.
     Adjust them once, then "Save these settings for all projects".
  4. Words not in the dictionary appear red as [WORD] with chips: add a new symbol, reuse a similar
     sign, or "skip" words that need no sign (the, is, ...).
  5. Save (Ctrl+S) keeps your work (also auto-saves once the project has a name). Open... continues it.
  6. "Finish & export .brl" (Ctrl+E) writes  <name>.brl + <name>.txt + project.json
     to  <projects folder>\<your name>\<project>\   (27 lines x 34 cells, CRLF, form feed between pages).

DICTIONARY
  data\rules.txt           the base rules file (Settings can load a new one). Words = "1 [WORD]=CODE -" lines.
  data\custom_rules.txt    words/symbols added by users (shared by everybody; merged safely when several add at once).
  A word is matched case-insensitively; multi-word signs (HOW MANY, HOLY SPIRIT) win over single words.

AI KNOWLEDGE  (left pane > tab "Ask / Knowledge")
  Put what the AI should know about Global Dots into  data\knowledge\  or add it from the app:
    "+ Add file"  (.txt .md .csv .json .docx - PDF: save as .docx or .txt first)   "+ Write a note"
  Then type a question ("How do I show a future time?"). The program
    - searches all documents offline (ranked passages, your words highlighted, sources named),
    - shows the dictionary signs for words in your question,
    - and, if Ollama is running, writes a short answer using ONLY those passages (cites [1], [2]).
  The same knowledge is also given to Ollama when it suggests picture ideas for a word with no sign.
  Deleted documents are moved to data\knowledge\_deleted (nothing is lost).
  Tips: one topic per document; clear headings; write codes exactly as they must appear.

AI (built-in + Ollama)
  Built-in (always offline): learns which style you give to which kind of sentence, suggests next words,
  finds similar dictionary words and proposes new unused codes in the style of existing signs
  (arrows, mirrors, persons...). Data is in data\model.json.
  Ollama (optional, offline once installed, install it on the server PC): run  ollama pull llama3.2
  then choose the model in Settings. Used for knowledge answers, rewording and picture ideas.

BACKUP
  Copy the whole folder (data\ and Projects\ hold everything people created).
