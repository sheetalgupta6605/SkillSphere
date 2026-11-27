export const SUPPORTED_LANGUAGES = [
  { id: "python", label: "Python" },
  { id: "javascript", label: "JavaScript" },
  { id: "typescript", label: "TypeScript" },
  { id: "nodejs", label: "Node.js" },
  { id: "react", label: "React.js" },
  { id: "java", label: "Java" },
  { id: "cpp", label: "C++" },
  { id: "c", label: "C" },
  { id: "html", label: "HTML" },
  { id: "css", label: "CSS" },
  { id: "sql", label: "SQL" },
  { id: "php", label: "PHP" },
];

export const LANGUAGE_STARTERS = {
  python: `# Read input from stdin and print output\nimport sys\n\ndef solve():\n    data = sys.stdin.read().strip()\n    print(data)\n\nif __name__ == "__main__":\n    solve()\n`,
  javascript: `const fs = require('fs');\nconst input = fs.readFileSync(0, 'utf8').trim();\nconsole.log(input);\n`,
  nodejs: `const fs = require('fs');\nconst input = fs.readFileSync(0, 'utf8').trim();\nconsole.log(input);\n`,
  typescript: `const greeting: string = "Hello SkillSphere";\nconsole.log(greeting);\n`,
  react: `function App() {\n  const [count, setCount] = React.useState(0);\n  return (\n    <div>\n      <h2>React Live Component</h2>\n      <p>Count: {count}</p>\n      <button onClick={() => setCount(c => c + 1)}>Increment</button>\n    </div>\n  );\n}\n`,
  java: `import java.util.*;\n\npublic class Main {\n    public static void main(String[] args) {\n        Scanner sc = new Scanner(System.in);\n        if (sc.hasNextLine()) {\n            System.out.println(sc.nextLine());\n        }\n    }\n}\n`,
  cpp: `#include <iostream>\n#include <string>\nusing namespace std;\n\nint main() {\n    string s;\n    getline(cin, s);\n    cout << s << endl;\n    return 0;\n}\n`,
  c: `#include <stdio.h>\n\nint main() {\n    printf("Hello SkillSphere\\n");\n    return 0;\n}\n`,
  html: `<div style="font-family: sans-serif; padding: 16px;">\n  <h1>SkillSphere Live HTML</h1>\n  <p>Edit this HTML to see live changes.</p>\n</div>\n`,
  css: `.preview-box {\n  font-family: system-ui, sans-serif;\n  padding: 20px;\n  border-radius: 12px;\n  background: #f8fafc;\n  border: 1px solid #cbd5e1;\n}\nbutton {\n  background: #2563eb;\n  color: white;\n  border: none;\n  padding: 8px 16px;\n  border-radius: 6px;\n}\n`,
  sql: `CREATE TABLE employees (id INT, name TEXT, salary INT);\nINSERT INTO employees VALUES (1, 'Alice', 90000), (2, 'Bob', 110000);\nSELECT name, salary FROM employees ORDER BY salary DESC;\n`,
  php: `<?php\n$input = trim(fgets(STDIN));\necho $input . "\\n";\n`,
};

export const CURATED_PROBLEMS = [
  {
    id: "two-sum",
    title: "Two Sum Indices",
    language: "python",
    description:
      "Given space-separated integers on the first line (the array) and a target integer on the second line, print the two 0-based indices (space-separated) whose values add up to target.",
    sample_test_cases: [
      { input: "2 7 11 15\n9", expected_output: "0 1" },
      { input: "3 2 4\n6", expected_output: "1 2" },
    ],
    hidden_test_cases: [
      { input: "3 3\n6", expected_output: "0 1" },
      { input: "1 5 9 12\n14", expected_output: "1 2" },
    ],
    starter_code: `import sys\n\nlines = sys.stdin.read().strip().splitlines()\nnums = list(map(int, lines[0].split()))\ntarget = int(lines[1])\nseen = {}\nfor i, n in enumerate(nums):\n    if target - n in seen:\n        print(seen[target - n], i)\n        break\n    seen[n] = i\n`,
  },
  {
    id: "palindrome-check",
    title: "Valid Palindrome",
    language: "python",
    description:
      "Read a single string from stdin. Print YES if it is a palindrome ignoring case and non-alphanumeric characters, otherwise print NO.",
    sample_test_cases: [
      { input: "A man, a plan, a canal: Panama", expected_output: "YES" },
      { input: "race a car", expected_output: "NO" },
    ],
    hidden_test_cases: [
      { input: "Madam", expected_output: "YES" },
      { input: "hello", expected_output: "NO" },
    ],
    starter_code: `import sys, re\ns = re.sub(r'[^a-zA-Z0-9]', '', sys.stdin.read()).lower()\nprint("YES" if s == s[::-1] else "NO")\n`,
  },
  {
    id: "react-counter",
    title: "Interactive React Counter",
    language: "react",
    description:
      "Build a React App component with Increment, Decrement, and Reset buttons that never goes below 0.",
    sample_test_cases: [],
    hidden_test_cases: [],
    starter_code: LANGUAGE_STARTERS.react,
  },
  {
    id: "sql-top-earners",
    title: "SQL Department Top Salaries",
    language: "sql",
    description:
      "Write a SQL query to create an employees table, insert sample rows, and select the top 2 highest-paid employees.",
    sample_test_cases: [],
    hidden_test_cases: [],
    starter_code: LANGUAGE_STARTERS.sql,
  },
];
