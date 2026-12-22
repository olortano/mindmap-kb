# Contributing

You can add a subject from the MindMap app without Git, or change any content
with a Git pull request. Both ways end in a public pull request that must pass
the same four gates and a review.

| You want to | Use |
| --- | --- |
| Add a new subject | [The app](#add-a-subject-without-git-recommended) (recommended) or [Git](#open-a-git-pull-request) |
| Correct or extend a subject that is already here | [Git](#open-a-git-pull-request) |

## Add a subject without Git (recommended)

You need [MindMap](https://github.com/olortano/mindmap#install) v1.0.0 and a
GitHub account. The button names below are from the English interface.

1. Open Studio Materiałów, the material studio, with `Mod+5`. `Mod` is Command
   on macOS and Ctrl on Windows and Linux.
2. Import a `.pdf`, `.pptx`, `.md` or `.txt` file, or paste a lecture
   transcript. You can also write the set by hand.
3. Select **Prepare notes** if you want an AI draft. MindMap reads the file on
   your computer. If your AI provider runs in the cloud, it receives the text.
4. Rewrite the draft in your own words and correct it until the local pre-check
   passes all four gates.
5. Select **Open PR on GitHub** and sign in with the code that the app shows.

The app creates the fork, the branch and the pull request, and writes its
description. The pull request shows your GitHub login. Q&A flashcards stay on
your computer.

If your build has no connection to GitHub, select **Export JSON** instead. This
saves the set as one file that another person can load on the **Data** screen of
MindMap. It does not open a pull request, and the file does not have the layout
of this repository. To contribute that content, use the Git steps below.

## Open a Git pull request

You need Node 24+ and pnpm.

1. Fork this repository, clone your fork and create a branch.
2. For a new subject, copy `fixtures/valid/subjects/classical-mechanics/` to
   `subjects/<slug>/` and replace its content. The [README](README.md#layout)
   describes each file.
3. Keep `"schemaVersion": 1` in every document. Every schema is `.strict()`, so
   a field that is not in [`schema/index.ts`](schema/index.ts) fails the check.
4. Write every text in both `pl` and `en`.
5. Run the same checks as CI:

   ```sh
   pnpm install
   pnpm check
   pnpm test:guardrails
   ```

6. Open a pull request against `main` and complete the checklist.

`pnpm check` also reads files that you have not committed. Keep notes and source
material outside the repository folder.

## The four gates

The app runs its own version of these gates before it sends anything. CI runs
the gates of this repository on every pull request. The
[README](README.md#the-gates) has the technical details.

### Gate 1: schema and sources

Documents must match the schema, and every reference must point to something that
exists. Every topic, glossary term and exercise needs a `sourceRef`. Its `note`
says truthfully where the content comes from:

```json
"sourceRef": {
  "type": "own-words",
  "note": "Written from my own understanding of introductory mechanics."
}
```

The gate rejects a `note` that contains one of these words, in upper or lower
case:

- `TODO`, `TBD`, `FIXME`
- `slide`, `slides`, `slajd`, `pptx`, `powerpoint`

Close variants such as `slajdy`, `slideshow` and `ppt` fail too.

### Gate 2: formulas

Exercises are optional. If you add one, its formula must give a finite number
across the ranges of its parameters. With no exercises there is nothing to
calculate, so the gate is `N/A` and does not block you. MindMap shows it as
`N/A`, and `pnpm check` prints `PASS` with `0 exercise(s)`.

### Gate 3: no personal data

Leave out every email address, phone number and name of a lecturer or student.
The gate finds patterns, such as an academic title before a name. It misses a
name without a title, so check for those yourself.

### Gate 4: text only

Never add slide decks, PDFs, images or other binary files. The gate accepts only
the text formats that the [README](README.md#the-gates) lists.

The gate cannot tell whether text was copied. Do not paste passages from slides,
lectures or textbooks, even as JSON. Learn from the material, then explain it in
your own words.

## License

The content of this repository is under [CC-BY-SA-4.0](LICENSE). By contributing
you agree to publish your work under it. Anyone may then share and adapt the work
if they give credit and keep the same license. Contribute only what you have the
right to license this way.

The MindMap app is a separate project under the MIT license. To change the app,
go to [olortano/mindmap](https://github.com/olortano/mindmap).
