"""The words MyNotes itself writes in a Word, in the language of the notes: titles, captions and comments.

The engine writes its remarks in Italian. A comment is turned into the language of the notes when the Word
is built, so notes saved by any version get it too. A sentence of the model is left as the model wrote it.
"""
from __future__ import annotations

import re

LABELS = {
    'en': {'lesson': 'Lecture', 'overview': 'Lecture overview', 'questions': 'Review questions', 'recap': 'Recap', 'key_points': 'Key takeaways',
           'formulas': 'Formulas', 'figure': 'Figure', 'page': 'page', 'course_figure': 'Relevant course visual', 'supplement': 'Supplementary slide material', 'ai_notice': 'Written with AI: it can be wrong. Check it against your sources.'},
    'it': {'lesson': 'Lezione', 'overview': 'Argomenti della lezione', 'questions': 'Domande di ripasso', 'recap': 'Riepilogo', 'key_points': 'Punti chiave',
           'formulas': 'Formule', 'figure': 'Figura', 'page': 'pagina', 'course_figure': 'Figura del corso', 'supplement': 'Integrazione dalle slide', 'ai_notice': 'Scritto con l’intelligenza artificiale: può contenere errori. Confrontalo con le fonti.'},
    'fr': {'lesson': 'Cours', 'overview': 'Plan du cours', 'questions': 'Questions de révision', 'recap': 'Résumé', 'key_points': 'Points clés',
           'formulas': 'Formules', 'figure': 'Figure', 'page': 'page', 'course_figure': 'Figure du cours', 'supplement': 'Complément tiré des diapositives', 'ai_notice': 'Rédigé avec une IA : des erreurs sont possibles. Vérifie avec tes sources.'},
    'es': {'lesson': 'Clase', 'overview': 'Temas de la clase', 'questions': 'Preguntas de repaso', 'recap': 'Resumen', 'key_points': 'Puntos clave',
           'formulas': 'Fórmulas', 'figure': 'Figura', 'page': 'página', 'course_figure': 'Figura del curso', 'supplement': 'Material complementario de las diapositivas', 'ai_notice': 'Escrito con IA: puede contener errores. Compruébalo con tus fuentes.'},
    'de': {'lesson': 'Vorlesung', 'overview': 'Themen der Vorlesung', 'questions': 'Wiederholungsfragen', 'recap': 'Zusammenfassung', 'key_points': 'Kernpunkte',
           'formulas': 'Formeln', 'figure': 'Abbildung', 'page': 'Seite', 'course_figure': 'Abbildung aus dem Kurs', 'supplement': 'Ergänzung aus den Folien', 'ai_notice': 'Mit KI geschrieben: Fehler sind möglich. Prüfe es mit deinen Quellen.'},
}
# A recap can be asked for in Italian or English, whatever the notes are in: its title then says so.
RECAP_IN = {'it': 'Riepilogo in italiano', 'en': 'Recap in English'}
NAMES = {'it': 'it', 'fr': 'fr', 'es': 'es', 'sp': 'es', 'de': 'de', 'ge': 'de', 'te': 'de'}  # `fr`, `fr-CH`, `French`, `francese`…
CALLED = {'en': 'English', 'it': 'Italian', 'fr': 'French', 'es': 'Spanish', 'de': 'German', 'pt': 'Portuguese', 'nl': 'Dutch'}
SPELLING = {'en': 'en-US', 'it': 'it-IT', 'fr': 'fr-FR', 'es': 'es-ES', 'de': 'de-DE'}  # What Word checks the spelling in.
OTHERS = ('en', 'fr', 'es', 'de')
# `{}` is a name or a number, which stays as it is.
COMMENTS = {
    'Una figura scelta per questa lezione non è disponibile e non è stata inserita.': (
        'A figure chosen for this lecture isn’t available and was left out.',
        'Une figure choisie pour ce cours n’est pas disponible et n’a pas été insérée.',
        'Una figura elegida para esta clase no está disponible y no se ha incluido.',
        'Eine für diese Vorlesung gewählte Abbildung ist nicht verfügbar und fehlt hier.'),
    'Manca una figura richiesta espressamente per questa lezione.': (
        'A figure you asked for in this lecture is missing.',
        'Il manque une figure que tu avais demandée pour ce cours.',
        'Falta una figura que habías pedido para esta clase.',
        'Eine Abbildung, die du für diese Vorlesung verlangt hast, fehlt.'),
    'Il modello non ha aperto per intero questa figura o tabella: confronta la spiegazione con la slide.': (
        'The model didn’t open this figure or table in full: compare the explanation with the slide.',
        'Le modèle n’a pas ouvert cette figure ou ce tableau en entier : compare l’explication avec la diapositive.',
        'El modelo no abrió por completo esta figura o tabla: compara la explicación con la diapositiva.',
        'Das Modell hat diese Abbildung oder Tabelle nicht ganz geöffnet: Vergleiche die Erklärung mit der Folie.'),
    'Questa slide non ha testo leggibile e il modello non l’ha aperta per intero: confronta la spiegazione con la slide.': (
        'This slide has no readable text and the model didn’t open it in full: compare the explanation with the slide.',
        'Cette diapositive n’a pas de texte lisible et le modèle ne l’a pas ouverte en entier : compare l’explication avec la diapositive.',
        'Esta diapositiva no tiene texto legible y el modelo no la abrió por completo: compara la explicación con la diapositiva.',
        'Diese Folie hat keinen lesbaren Text und das Modell hat sie nicht ganz geöffnet: Vergleiche die Erklärung mit der Folie.'),
    'Lo stesso passaggio compare anche nella lezione {}.': (
        'The same passage is also in lecture {}.',
        'Le même passage figure aussi dans le cours {}.',
        'El mismo pasaje aparece también en la clase {}.',
        'Derselbe Abschnitt steht auch in Vorlesung {}.'),
    'Slide senza una spiegazione collegata negli appunti ({}): {}.': (
        'Slides with no explanation linked to them in the notes ({}): {}.',
        'Diapositives sans explication associée dans les notes ({}) : {}.',
        'Diapositivas sin una explicación asociada en los apuntes ({}): {}.',
        'Folien ohne zugehörige Erklärung in den Notizen ({}): {}.'),
    'Il modello non ha detto nulla di queste slide ({}): {}. Se sono state spiegate a lezione, mancano negli appunti.': (
        'The model said nothing about these slides ({}): {}. If they were explained in class, they are missing from the notes.',
        'Le modèle n’a rien dit de ces diapositives ({}) : {}. Si elles ont été expliquées en cours, elles manquent dans les notes.',
        'El modelo no dijo nada de estas diapositivas ({}): {}. Si se explicaron en clase, faltan en los apuntes.',
        'Das Modell hat zu diesen Folien nichts gesagt ({}): {}. Wenn sie in der Vorlesung erklärt wurden, fehlen sie in den Notizen.'),
    'Un file della lezione è cambiato da quando è cominciata la scrittura; gli appunti usano la versione precedente: {}.': (
        'A file of this lecture changed after the writing began; the notes use the earlier version: {}.',
        'Un fichier de ce cours a changé après le début de la rédaction ; les notes utilisent la version précédente : {}.',
        'Un archivo de esta clase cambió después de empezar a escribir; los apuntes usan la versión anterior: {}.',
        'Eine Datei dieser Vorlesung wurde nach Beginn des Schreibens geändert; die Notizen nutzen die frühere Version: {}.'),
    'Una formula contiene un simbolo che Word non ha saputo convertire: controllala.': (
        'A formula has a symbol that Word couldn’t convert: check it.',
        'Une formule contient un symbole que Word n’a pas su convertir : vérifie-la.',
        'Una fórmula contiene un símbolo que Word no pudo convertir: revísala.',
        'Eine Formel enthält ein Zeichen, das Word nicht umwandeln konnte: Prüfe sie.'),
    'Qui il testo conteneva segni di formattazione rimasti aperti: controlla che si legga bene.': (
        'The text here had formatting marks left open: check that it reads well.',
        'Le texte contenait ici des marques de mise en forme restées ouvertes : vérifie qu’il se lit bien.',
        'Aquí el texto tenía marcas de formato sin cerrar: comprueba que se lea bien.',
        'Hier enthielt der Text offene Formatierungszeichen: Prüfe, ob er gut lesbar ist.'),
    'Questa tabella era incompleta: controlla righe e colonne.': (
        'This table was incomplete: check its rows and columns.',
        'Ce tableau était incomplet : vérifie les lignes et les colonnes.',
        'Esta tabla estaba incompleta: revisa las filas y las columnas.',
        'Diese Tabelle war unvollständig: Prüfe Zeilen und Spalten.'),
    'Nella tabella mancavano alcune celle: sono state lasciate vuote.': (
        'Some cells of this table were missing: they were left empty.',
        'Il manquait des cellules dans ce tableau : elles sont restées vides.',
        'En esta tabla faltaban algunas celdas: se han dejado vacías.',
        'In dieser Tabelle fehlten einige Zellen: Sie sind leer geblieben.'),
    'Questo passaggio è riportato come testo semplice: controllane formule e impaginazione.': (
        'This passage is here as plain text: check its formulas and layout.',
        'Ce passage est reproduit en texte simple : vérifie les formules et la mise en page.',
        'Este pasaje aparece como texto sin formato: revisa las fórmulas y el diseño.',
        'Dieser Abschnitt steht hier als einfacher Text: Prüfe Formeln und Layout.'),
    'Passaggio senza una fonte collegata: verificalo con la registrazione o le slide.': (
        'No source is linked to this passage: check it against the recording or the slides.',
        'Aucune source n’est associée à ce passage : vérifie-le avec l’enregistrement ou les diapositives.',
        'Este pasaje no tiene una fuente asociada: compruébalo con la grabación o las diapositivas.',
        'Zu diesem Abschnitt gehört keine Quelle: Prüfe ihn anhand der Aufnahme oder der Folien.'),
    'In questa tabella un totale non torna: ricontrolla i numeri.': (
        'A total in this table doesn’t add up: check the numbers again.',
        'Un total de ce tableau n’est pas juste : revérifie les nombres.',
        'Un total de esta tabla no cuadra: revisa los números.',
        'Eine Summe in dieser Tabelle stimmt nicht: Prüfe die Zahlen noch einmal.'),
    'I numeri di questa tabella non compaiono nelle fonti collegate: verificali.': (
        'The numbers of this table aren’t in the linked sources: check them.',
        'Les nombres de ce tableau ne figurent pas dans les sources associées : vérifie-les.',
        'Los números de esta tabla no aparecen en las fuentes asociadas: compruébalos.',
        'Die Zahlen dieser Tabelle stehen nicht in den zugehörigen Quellen: Prüfe sie.'),
    'Qui una percentuale non corrisponde al rapporto indicato: ricontrolla il calcolo.': (
        'A percentage here doesn’t match the ratio given: check the calculation again.',
        'Un pourcentage ne correspond pas ici au rapport indiqué : revérifie le calcul.',
        'Aquí un porcentaje no corresponde a la proporción indicada: revisa el cálculo.',
        'Hier passt ein Prozentwert nicht zum angegebenen Verhältnis: Rechne noch einmal nach.'),
    'Mancano le domande di ripasso.': (
        'The review questions are missing.', 'Il manque les questions de révision.', 'Faltan las preguntas de repaso.', 'Die Wiederholungsfragen fehlen.'),
    'Manca il riepilogo finale: controlla che gli appunti arrivino alla fine della lezione.': (
        'The final recap is missing: check that the notes reach the end of the lecture.',
        'Il manque le résumé final : vérifie que les notes vont jusqu’à la fin du cours.',
        'Falta el resumen final: comprueba que los apuntes lleguen al final de la clase.',
        'Die Zusammenfassung am Ende fehlt: Prüfe, ob die Notizen bis zum Schluss der Vorlesung reichen.'),
    'Ho tolto dagli appunti una domanda senza risposta: «{}»': (
        'A question without an answer was taken out of the notes: “{}”',
        'Une question sans réponse a été retirée des notes : « {} »',
        'Se ha quitado de los apuntes una pregunta sin respuesta: «{}»',
        'Eine Frage ohne Antwort wurde aus den Notizen entfernt: „{}“'),
    'Citava una fonte che questa lezione non ha, e il riferimento è stato tolto: controlla questo passaggio.': (
        'This cited a source the lecture doesn’t have, and the reference was removed: check this passage.',
        'Ce passage citait une source que ce cours n’a pas, et la référence a été retirée : vérifie-le.',
        'Este pasaje citaba una fuente que la clase no tiene, y se ha quitado la referencia: compruébalo.',
        'Hier wurde eine Quelle genannt, die es in dieser Vorlesung nicht gibt; der Verweis ist entfernt: Prüfe diesen Abschnitt.'),
    'La risposta chiamava questa lezione «{}»: controlla che il testo sia quello giusto.': (
        'The answer called this lecture “{}”: check that the text is the right one.',
        'La réponse appelait ce cours « {} » : vérifie que le texte est le bon.',
        'La respuesta llamaba a esta clase «{}»: comprueba que el texto sea el correcto.',
        'Die Antwort nannte diese Vorlesung „{}“: Prüfe, ob es der richtige Text ist.'),
    'La risposta conteneva anche testo per {}, non richiesto: non è stato inserito.': (
        'The answer also had text for {}, which nobody asked for: it was left out.',
        'La réponse contenait aussi du texte pour {}, qui n’était pas demandé : il n’a pas été inséré.',
        'La respuesta traía también texto para {}, que no se había pedido: no se ha incluido.',
        'Die Antwort enthielt auch Text für {}, der nicht verlangt war: Er fehlt hier.'),
    'Il modello ha segnalato un errore dopo aver consegnato il testo: controlla che gli ultimi argomenti della lezione ci siano.': (
        'The model reported an error after it delivered the text: check that the last topics of the lecture are here.',
        'Le modèle a signalé une erreur après avoir remis le texte : vérifie que les derniers sujets du cours y sont.',
        'El modelo avisó de un error después de entregar el texto: comprueba que estén los últimos temas de la clase.',
        'Das Modell hat nach der Abgabe des Textes einen Fehler gemeldet: Prüfe, ob die letzten Themen der Vorlesung da sind.'),
    'Il modello ha messo questi passaggi fuori dal testo principale: possono ripetere la lezione con altre parole.': (
        'The model put these passages outside the main text: they may repeat the lecture in other words.',
        'Le modèle a mis ces passages hors du texte principal : ils peuvent répéter le cours avec d’autres mots.',
        'El modelo puso estos pasajes fuera del texto principal: pueden repetir la clase con otras palabras.',
        'Das Modell hat diese Abschnitte außerhalb des Haupttextes geliefert: Sie können die Vorlesung mit anderen Worten wiederholen.'),
    'Il modello ha restituito anche questo testo, non inserito negli appunti: {}': (
        'The model also returned this text, which is not in the notes: {}',
        'Le modèle a aussi renvoyé ce texte, qui n’est pas dans les notes : {}',
        'El modelo devolvió también este texto, que no está en los apuntes: {}',
        'Das Modell hat auch diesen Text geliefert, der nicht in den Notizen steht: {}'),
    'La risposta non aveva il testo principale: la lezione è stata composta dagli altri campi. Controlla che sia completa.': (
        'The answer came without its main text: the lecture was put together from the rest. Check that it is complete.',
        'La réponse n’avait pas de texte principal : le cours a été composé à partir du reste. Vérifie qu’il est complet.',
        'La respuesta no traía el texto principal: la clase se ha compuesto con el resto. Comprueba que esté completa.',
        'Der Antwort fehlte der Haupttext: Die Vorlesung wurde aus dem Rest zusammengesetzt. Prüfe, ob sie vollständig ist.'),
    'Il modello ha lasciato aperto: {}': (
        'The model left this open: {}', 'Le modèle a laissé en suspens : {}', 'El modelo dejó pendiente: {}', 'Das Modell hat offengelassen: {}'),
    'Il riepilogo sembra in inglese anziché in italiano, come avevi chiesto. Il testo è rimasto com’era.': (
        'The recap looks like English instead of the Italian you asked for. The text was left as it was.',
        'Le résumé semble être en anglais et non en italien, comme tu l’avais demandé. Le texte est resté tel quel.',
        'El resumen parece estar en inglés y no en italiano, como habías pedido. El texto se ha dejado como estaba.',
        'Die Zusammenfassung ist offenbar auf Englisch statt wie gewünscht auf Italienisch. Der Text blieb unverändert.'),
    'Questo passaggio riguarda un argomento spiegato in un’altra lezione, ed è rimasto come richiamo: può ripeterla.': (
        'This passage is about a topic explained in another lecture, and stays as a reminder: it may repeat it.',
        'Ce passage porte sur un sujet expliqué dans un autre cours, et reste comme rappel : il peut le répéter.',
        'Este pasaje trata un tema explicado en otra clase y queda como recordatorio: puede repetirla.',
        'Dieser Abschnitt behandelt ein Thema aus einer anderen Vorlesung und bleibt als Erinnerung: Er kann sie wiederholen.'),
    'Il modello dice che il docente ha spiegato questa risorsa, ma nella registrazione non risulta: ci sono solo il titolo e il link presi dalle slide.': (
        'The model says the lecturer explained this resource, but the recording doesn’t show it: only the title and link from the slides are here.',
        'Le modèle dit que l’enseignant a expliqué cette ressource, mais l’enregistrement ne le montre pas : seuls le titre et le lien des diapositives sont ici.',
        'El modelo dice que el docente explicó este recurso, pero no consta en la grabación: solo están el título y el enlace de las diapositivas.',
        'Laut Modell wurde diese Quelle in der Vorlesung erklärt, in der Aufnahme ist das nicht zu finden: Hier stehen nur Titel und Link aus den Folien.'),
    'Qui la trascrizione è incerta: riascolta questo punto della registrazione prima di fidarti.': (
        'The transcript is uncertain here: listen to this point of the recording again before you rely on it.',
        'La transcription est incertaine ici : réécoute ce moment de l’enregistrement avant de t’y fier.',
        'Aquí la transcripción es dudosa: vuelve a escuchar este punto de la grabación antes de fiarte.',
        'Hier ist das Transkript unsicher: Hör dir diese Stelle der Aufnahme noch einmal an, bevor du dich darauf verlässt.'),
}
# What earlier versions said, saved with their notes.
FORMER = {
    'Il riepilogo sembra in inglese anziché nella lingua italiana richiesta. Segnalazione locale; testo conservato senza riscrittura automatica.':
        'Il riepilogo sembra in inglese anziché in italiano, come avevi chiesto. Il testo è rimasto com’era.',
    'Passaggio collegato alla spiegazione principale dell’altra lezione, conservato come richiamo. Possibili ripetizioni segnalate senza riscrittura automatica.':
        'Questo passaggio riguarda un argomento spiegato in un’altra lezione, ed è rimasto come richiamo: può ripeterla.',
    'Il modello indicava questa risorsa come spiegata dal docente senza collegare il parlato. Conservati solo titolo e link delle slide; contenuto del video e attribuzione al docente non verificati.':
        'Il modello dice che il docente ha spiegato questa risorsa, ma nella registrazione non risulta: ci sono solo il titolo e il link presi dalle slide.',
    'Le fonti collegate contengono un’incertezza pertinente. Standard esegue controlli locali, senza verifica semantica del modello.':
        'Qui la trascrizione è incerta: riascolta questo punto della registrazione prima di fidarti.',
}
# The sentence of whole_lesson.missing, whose parts come and go.
INCOMPLETE = 'Questi appunti sono incompleti: '
PARTS = (
    (r'arrivano al minuto (\d+) di (\d+)', ('they reach minute {} of {}', 'elles vont jusqu’à la minute {} sur {}', 'llegan al minuto {} de {}', 'sie reichen bis Minute {} von {}')),
    (r'usano solo la prima parte della trascrizione, circa il (\d+)%', (
        'they use only the first part of the transcript, about {}%', 'elles n’utilisent que le début de la transcription, environ {} %',
        'usan solo la primera parte de la transcripción, alrededor del {} %', 'sie nutzen nur den ersten Teil des Transkripts, etwa {} %')),
    (r'si interrompono alla sezione «(.+?)»(?=; manca|\.$)', ('they stop at the section “{}”', 's’arrêtent à la section « {} »', 'se interrumpen en la sección «{}»', 'sie enden im Abschnitt „{}“')),
    (r'(?:la sezione|le sezioni) su «(.+?)»(?=, le domande| e |, altri|\.$)', (
        'nothing is written about “{}”', 'rien n’est écrit sur « {} »', 'no hay nada escrito sobre «{}»', 'zu „{}“ steht nichts da')),
    (r'più di metà dei (\d+) argomenti elencati all’inizio', (
        'more than half of the {} topics listed at the start are missing', 'plus de la moitié des {} sujets annoncés au début manquent',
        'falta más de la mitad de los {} temas indicados al principio', 'mehr als die Hälfte der {} anfangs genannten Themen fehlt')),
    (r'le domande di ripasso(?= e il riepilogo\.$|\.$)', ('the review questions are missing', 'il manque les questions de révision', 'faltan las preguntas de repaso', 'die Wiederholungsfragen fehlen')),
    (r'il riepilogo\.$', ('the recap is missing', 'il manque le résumé', 'falta el resumen', 'die Zusammenfassung fehlt')),
)
BETWEEN = ('”, “', ' », « ', '», «', '“, „')
HALF = ('These notes are incomplete: ', 'Ces notes sont incomplètes : ', 'Estos apuntes están incompletos: ', 'Diese Notizen sind unvollständig: ')


def named(language: str) -> str:
    """A language as a writer reads it: `it` alone was the English word, in "write any other question in it"."""
    return CALLED.get(str(language or 'en').strip().casefold(), str(language or 'English').strip())


def language_of(name: str) -> str:
    """The language of the labels: the one of the notes when MyNotes has words for it, English otherwise."""
    return NAMES.get(str(name or '').strip().casefold()[:2], 'en')


def label(key: str, language: str) -> str:
    return LABELS[language_of(language)][key]


def supplement(language: str) -> str:
    return label('supplement', language) + (' : ' if language_of(language) == 'fr' else ': ')


def recap_heading(language: str, recap_language: str) -> str:
    """Name the recap's language only when it differs from the notes'."""
    wanted = language_of(language if recap_language == 'same_as_notes' else recap_language)
    return label('recap', language) if wanted == language_of(language) else RECAP_IN.get(wanted) or LABELS[wanted]['recap']


def _shape(sentence):
    return re.compile('(.+?)'.join(map(re.escape, sentence.split('{}'))), re.S)


_SHAPES = [(_shape(sentence), words) for sentence, words in COMMENTS.items()]


def comment_in(language: str, sentence: str) -> str:
    """One remark of MyNotes in the language of the notes. What it does not recognize, a model wrote: it stays."""
    sentence, language = FORMER.get(sentence, sentence), language_of(language)
    if language == 'it':
        return sentence
    if (second := sentence.find(' La risposta conteneva anche testo per ')) > 0:  # Two remarks about one answer.
        return f'{comment_in(language, sentence[:second])} {comment_in(language, sentence[second + 1:])}'
    place = OTHERS.index(language)
    if sentence.startswith(INCOMPLETE):
        found = [words[place].format(*(part.replace('», «', BETWEEN[place]) for part in match.groups())) for pattern, words in PARTS if (match := re.search(pattern, sentence))]
        return HALF[place] + '; '.join(found) + '.' if found else HALF[place].rstrip(' :') + '.'
    return next((words[place].format(*match.groups()) for shape, words in _SHAPES if (match := shape.fullmatch(sentence))), sentence)
