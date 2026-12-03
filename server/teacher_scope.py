"""Teacher task scope. An empty assignment means unrestricted access."""
import json

GRADES = ('G10', 'G11', 'G12')
CLASSES = tuple(str(i) for i in range(1, 10))


def ensure(con):
    con.execute('CREATE TABLE IF NOT EXISTS teacher_classes ('
                'user_id TEXT NOT NULL, grade TEXT NOT NULL, class_name TEXT NOT NULL, '
                'PRIMARY KEY(user_id, grade, class_name))')


def scope(opener, current):
    if not current:
        return set()
    with opener() as con:
        rows = con.execute('SELECT grade,class_name FROM teacher_classes WHERE user_id=?',
                           (current['id'],)).fetchall()
    return {(row['grade'], row['class_name']) for row in rows} or None


def targets(record):
    grades = record.get('grades') or []
    classes = record.get('classes') or list(CLASSES)
    return {(grade, class_name) for grade in grades for class_name in
            ([''] if grade not in GRADES else classes)}


def can_publish(assigned, record):
    return assigned is None or bool(targets(record)) and targets(record) <= assigned


def can_see(assigned, record):
    if assigned is None:
        return True
    return bool(targets(record) & assigned)


def can_see_student(assigned, grade, class_name):
    return assigned is None or (grade, str(class_name or '')) in assigned


def student_ids(opener, ids):
    if not ids:
        return {}
    with opener() as con:
        marks = ','.join('?' for _ in ids)
        return {row['id']: (row['grade'], str(row['class_name'] or ''))
                for row in con.execute('SELECT u.id,p.grade,p.class_name FROM users u '
                                       'LEFT JOIN profiles p ON p.user_id=u.id '
                                       f'WHERE u.id IN ({marks})', ids)}
